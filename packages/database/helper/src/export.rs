//! Writes the rows of a query to a file in one of the export formats.

use std::borrow::Cow;
use std::collections::HashSet;
use std::fs::{File, OpenOptions};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::cells::to_hex;
use crate::error::{DatabaseError, Result};
use crate::protocol::{Cell, CellObject, FileFormat, ValueKind};
use crate::quoting::{Dialect, mysql_string_literal};

const FLUSH_AT: usize = 64 * 1024;
const BUFFER_CAPACITY: usize = FLUSH_AT + 4096;

/// Tells apart the partial files of the exports of this helper, so two exports to one path never share one.
static NEXT_PARTIAL: AtomicU64 = AtomicU64::new(0);
const PARTIAL_ATTEMPTS: u32 = 64;

/// A file written under a name of its own, `<path>.<pid>-<n>.partial`, and renamed once complete. Dropping it before that removes the partial file.
pub struct PartialFile {
    destination: PathBuf,
    partial: PathBuf,
    committed: bool,
}

impl PartialFile {
    pub fn create(path: &str) -> Result<(PartialFile, File)> {
        let destination = PathBuf::from(path);

        if !destination.is_absolute() {
            return Err(DatabaseError::invalid_request("The path of an export must be absolute."));
        }

        let mut attempts = 0;

        loop {
            let mut partial = destination.clone().into_os_string();
            partial.push(format!(".{}-{}.partial", std::process::id(), NEXT_PARTIAL.fetch_add(1, Ordering::Relaxed)));
            let partial = PathBuf::from(partial);

            // `create_new` refuses a name that is there, a link included, so nothing else is written through it.
            match OpenOptions::new().write(true).create_new(true).open(&partial) {
                Ok(file) => {
                    return Ok((
                        PartialFile {
                            destination,
                            partial,
                            committed: false,
                        },
                        file,
                    ));
                }
                Err(error) if error.kind() == ErrorKind::AlreadyExists && attempts < PARTIAL_ATTEMPTS => attempts += 1,
                Err(error) => return Err(error.into()),
            }
        }
    }

    pub fn partial_path(&self) -> &Path {
        &self.partial
    }

    /// Moves the finished file into place, replacing an existing one.
    pub fn commit(&mut self) -> Result<()> {
        std::fs::rename(&self.partial, &self.destination)?;
        self.committed = true;

        Ok(())
    }
}

impl Drop for PartialFile {
    fn drop(&mut self) {
        if !self.committed {
            let _ = std::fs::remove_file(&self.partial);
        }
    }
}

/// Encodes rows into a buffer that the caller writes out whenever it is full.
pub struct Exporter {
    format: FileFormat,
    dialect: Dialect,
    names: Vec<String>,

    /// Per column, whether the server computes it. No INSERT may name such a column.
    generated: Vec<bool>,

    insert_head: String,
    buffer: Vec<u8>,
    rows: u64,
    bytes: u64,
}

impl Exporter {
    pub fn new(format: FileFormat, dialect: Dialect, names: Vec<String>, generated: &[String], header: bool, table_name: &str) -> Exporter {
        let generated: Vec<bool> = names.iter().map(|name| generated.contains(name)).collect();

        let names = match format {
            FileFormat::Csv | FileFormat::Tsv => names,
            FileFormat::Json | FileFormat::Sql => unique_names(names),
        };

        let inserted: Vec<String> = names
            .iter()
            .zip(&generated)
            .filter(|(_, generated)| !**generated)
            .map(|(name, _)| dialect.quote_ident(name))
            .collect();

        let insert_head = format!("INSERT INTO {} ({}) VALUES (", dialect.quote_ident(table_name), inserted.join(", "));

        let mut exporter = Exporter {
            format,
            dialect,
            names,
            generated,
            insert_head,
            buffer: Vec::with_capacity(BUFFER_CAPACITY),
            rows: 0,
            bytes: 0,
        };

        match format {
            FileFormat::Csv | FileFormat::Tsv if header => {
                let line = exporter.names.iter().cloned().map(Cell::Text).collect::<Vec<_>>();
                exporter.write_delimited(&line);
                exporter.rows -= 1;
            }
            FileFormat::Json => exporter.buffer.push(b'['),
            _ => {}
        }

        exporter
    }

    /// Adds a row. `kinds` says what each cell holds, which in SQLite can differ from row to row.
    pub fn push(&mut self, row: &[Cell], kinds: &[ValueKind]) {
        match self.format {
            FileFormat::Csv | FileFormat::Tsv => self.write_delimited(row),
            FileFormat::Json => self.write_json(row),
            FileFormat::Sql => self.write_insert(row, kinds),
        }
    }

    pub fn is_full(&self) -> bool {
        self.buffer.len() >= FLUSH_AT
    }

    /// The encoded bytes so far, which the caller writes out.
    pub fn take(&mut self) -> Vec<u8> {
        self.bytes += self.buffer.len() as u64;

        std::mem::replace(&mut self.buffer, Vec::with_capacity(BUFFER_CAPACITY))
    }

    pub fn finish(&mut self) {
        if self.format == FileFormat::Json {
            self.buffer.extend_from_slice(b"\n]\n");
        }
    }

    pub fn rows(&self) -> u64 {
        self.rows
    }

    pub fn bytes(&self) -> u64 {
        self.bytes
    }

    fn write_delimited(&mut self, row: &[Cell]) {
        let tab = self.format == FileFormat::Tsv;

        for (index, cell) in row.iter().enumerate() {
            if index > 0 {
                self.buffer.push(if tab { b'\t' } else { b',' });
            }

            if tab {
                self.write_tsv_field(cell);
            } else {
                self.write_csv_field(cell);
            }
        }

        // A reader skips an empty line, and with it a row whose only field is empty.
        if let [cell] = row
            && !tab
            && plain_text(cell).is_empty()
        {
            self.buffer.extend_from_slice(b"\"\"");
        }

        self.buffer.extend_from_slice(if tab { b"\n" } else { b"\r\n" });
        self.rows += 1;
    }

    fn write_csv_field(&mut self, cell: &Cell) {
        let text = plain_text(cell);

        if text.contains(['"', ',', '\r', '\n']) {
            self.buffer.push(b'"');
            self.buffer.extend_from_slice(text.replace('"', "\"\"").as_bytes());
            self.buffer.push(b'"');
        } else {
            self.buffer.extend_from_slice(text.as_bytes());
        }
    }

    fn write_tsv_field(&mut self, cell: &Cell) {
        if matches!(cell, Cell::Null) {
            self.buffer.extend_from_slice(b"\\N");

            return;
        }

        // The escaped characters are ASCII, which never occurs inside a multi-byte UTF-8 character.
        for byte in plain_text(cell).bytes() {
            match byte {
                b'\t' => self.buffer.extend_from_slice(b"\\t"),
                b'\n' => self.buffer.extend_from_slice(b"\\n"),
                b'\r' => self.buffer.extend_from_slice(b"\\r"),
                b'\\' => self.buffer.extend_from_slice(b"\\\\"),
                other => self.buffer.push(other),
            }
        }
    }

    fn write_json(&mut self, row: &[Cell]) {
        self.buffer.extend_from_slice(if self.rows == 0 { b"\n" } else { b",\n" });
        self.buffer.push(b'{');

        for (index, (name, cell)) in self.names.iter().zip(row).enumerate() {
            if index > 0 {
                self.buffer.push(b',');
            }

            self.buffer.extend_from_slice(json_string(name).as_bytes());
            self.buffer.push(b':');

            match cell {
                Cell::Null => self.buffer.extend_from_slice(b"null"),
                Cell::Bool(value) => self.buffer.extend_from_slice(value.to_string().as_bytes()),
                Cell::Number(number) => self.buffer.extend_from_slice(number.to_string().as_bytes()),
                other => self.buffer.extend_from_slice(json_string(&plain_text(other)).as_bytes()),
            }
        }

        self.buffer.push(b'}');
        self.rows += 1;
    }

    fn write_insert(&mut self, row: &[Cell], kinds: &[ValueKind]) {
        self.buffer.extend_from_slice(self.insert_head.as_bytes());
        let inserted = row.iter().zip(kinds).zip(&self.generated).filter(|(_, generated)| !**generated);

        for (index, ((cell, kind), _)) in inserted.enumerate() {
            if index > 0 {
                self.buffer.extend_from_slice(b", ");
            }

            self.buffer.extend_from_slice(sql_literal(self.dialect, *kind, cell).as_bytes());
        }

        self.buffer.extend_from_slice(b");\n");
        self.rows += 1;
    }
}

/// The names with a number behind each repeated one, since a JSON reader keeps one value per key and an INSERT takes a column once.
fn unique_names(names: Vec<String>) -> Vec<String> {
    let mut taken: HashSet<String> = names.iter().cloned().collect();
    let mut seen = HashSet::new();

    names
        .into_iter()
        .map(|name| {
            if seen.insert(name.clone()) {
                return name;
            }

            let mut number = 2;

            while !taken.insert(format!("{name}_{number}")) {
                number += 1;
            }

            format!("{name}_{number}")
        })
        .collect()
}

/// The text of a cell as a file shows it: binary values as lowercase hex.
fn plain_text(cell: &Cell) -> Cow<'_, str> {
    match cell {
        Cell::Null => Cow::Borrowed(""),
        Cell::Bool(value) => Cow::Owned(value.to_string()),
        Cell::Number(number) => Cow::Owned(number.to_string()),
        Cell::Text(text) => Cow::Borrowed(text),
        Cell::Object(CellObject::Binary { hex, .. }) => Cow::Borrowed(hex),
        Cell::Object(CellObject::LongText { preview, .. }) => Cow::Borrowed(preview),
    }
}

fn json_string(text: &str) -> String {
    serde_json::to_string(text).unwrap_or_else(|_| "\"\"".to_string())
}

/// Digits with an optional sign, fraction and exponent, which a SQL literal can leave unquoted.
fn is_plain_number(text: &str) -> bool {
    let digits = text.strip_prefix(['-', '+']).unwrap_or(text);

    let (mantissa, exponent) = match digits.split_once(['e', 'E']) {
        Some((mantissa, exponent)) => (mantissa, Some(exponent)),
        None => (digits, None),
    };

    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let all_digits = |part: &str| part.bytes().all(|byte| byte.is_ascii_digit());

    if whole.is_empty() && fraction.is_empty() || !all_digits(whole) || !all_digits(fraction) {
        return false;
    }

    exponent.is_none_or(|exponent| {
        let exponent = exponent.strip_prefix(['-', '+']).unwrap_or(exponent);

        !exponent.is_empty() && all_digits(exponent)
    })
}

fn string_literal(dialect: Dialect, text: &str) -> String {
    match dialect {
        // A SQLite string literal ends at a NUL, so such text goes in as the bytes it is made of.
        Dialect::Sqlite if text.contains('\0') => format!("CAST(X'{}' AS TEXT)", to_hex(text.as_bytes())),
        Dialect::Sqlite => format!("'{}'", text.replace('\'', "''")),
        Dialect::Mysql => mysql_string_literal(text).replace('\0', "\\0"),
    }
}

pub fn sql_literal(dialect: Dialect, kind: ValueKind, cell: &Cell) -> String {
    match cell {
        Cell::Null => "NULL".to_string(),
        Cell::Bool(value) => if *value { "1" } else { "0" }.to_string(),
        Cell::Number(number) => number.to_string(),
        Cell::Text(text) if matches!(kind, ValueKind::Integer | ValueKind::Decimal | ValueKind::Float) && is_plain_number(text) => text.clone(),
        // SQLite has no name for an infinity, but a literal beyond the range of a double becomes one.
        Cell::Text(text) if dialect == Dialect::Sqlite && kind == ValueKind::Float && text == "Infinity" => "9e999".to_string(),
        Cell::Text(text) if dialect == Dialect::Sqlite && kind == ValueKind::Float && text == "-Infinity" => "-9e999".to_string(),
        Cell::Text(text) => string_literal(dialect, text),
        Cell::Object(CellObject::LongText { preview, .. }) => string_literal(dialect, preview),
        // MySQL has no empty `0x` literal; its column keeps the type. SQLite has no column type to keep, so an empty string would read back as text.
        Cell::Object(CellObject::Binary { hex, .. }) if hex.is_empty() && dialect == Dialect::Mysql => "''".to_string(),
        Cell::Object(CellObject::Binary { hex, .. }) => match dialect {
            Dialect::Sqlite => format!("X'{hex}'"),
            Dialect::Mysql => format!("0x{hex}"),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Number;

    fn names(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    fn text(value: &str) -> Cell {
        Cell::Text(value.to_string())
    }

    fn number(value: i64) -> Cell {
        Cell::Number(Number::from(value))
    }

    fn binary(hex: &str) -> Cell {
        Cell::Object(CellObject::Binary {
            hex: hex.to_string(),
            length: (hex.len() / 2) as u64,
        })
    }

    fn encode(format: FileFormat, dialect: Dialect, header: bool, rows: &[Vec<Cell>]) -> String {
        written(
            Exporter::new(format, dialect, names(&["id", "note"]), &[], header, "users"),
            rows,
            &[ValueKind::Integer, ValueKind::Text],
        )
    }

    fn written(mut exporter: Exporter, rows: &[Vec<Cell>], kinds: &[ValueKind]) -> String {
        for row in rows {
            exporter.push(row, kinds);
        }

        exporter.finish();

        String::from_utf8(exporter.take()).unwrap()
    }

    #[test]
    fn csv_follows_rfc_4180() {
        let rows = vec![
            vec![number(1), text("plain")],
            vec![number(2), text("a,b")],
            vec![number(3), text("say \"hi\"")],
            vec![number(4), text("two\nlines")],
            vec![Cell::Null, text("")],
        ];

        assert_eq!(
            encode(FileFormat::Csv, Dialect::Sqlite, true, &rows),
            "id,note\r\n1,plain\r\n2,\"a,b\"\r\n3,\"say \"\"hi\"\"\"\r\n4,\"two\nlines\"\r\n,\r\n"
        );
    }

    #[test]
    fn csv_can_leave_out_the_header() {
        assert_eq!(encode(FileFormat::Csv, Dialect::Sqlite, false, &[vec![number(1), text("x")]]), "1,x\r\n");
    }

    #[test]
    fn csv_quotes_a_row_that_is_one_empty_field() {
        let exporter = Exporter::new(FileFormat::Csv, Dialect::Sqlite, names(&["nickname"]), &[], true, "users");

        assert_eq!(
            written(exporter, &[vec![Cell::Null], vec![text("")], vec![text("x")]], &[ValueKind::Text]),
            "nickname\r\n\"\"\r\n\"\"\r\nx\r\n"
        );
    }

    #[test]
    fn csv_writes_binary_as_hex() {
        assert_eq!(
            encode(FileFormat::Csv, Dialect::Sqlite, false, &[vec![number(1), binary("00ff")]]),
            "1,00ff\r\n"
        );
    }

    #[test]
    fn tsv_escapes_and_marks_null() {
        let rows = vec![vec![number(1), text("tab\there\nnew\\slash\rcr")], vec![number(2), Cell::Null]];

        assert_eq!(
            encode(FileFormat::Tsv, Dialect::Mysql, true, &rows),
            "id\tnote\n1\ttab\\there\\nnew\\\\slash\\rcr\n2\t\\N\n"
        );
    }

    #[test]
    fn json_is_an_array_of_objects() {
        let rows = vec![
            vec![number(1), text("a \"quote\"")],
            vec![text("9007199254740993"), Cell::Null],
            vec![Cell::Bool(true), binary("0a0b")],
        ];

        let output = encode(FileFormat::Json, Dialect::Sqlite, true, &rows);
        let parsed: serde_json::Value = serde_json::from_str(&output).unwrap();

        assert_eq!(
            parsed,
            serde_json::json!([
                { "id": 1, "note": "a \"quote\"" },
                { "id": "9007199254740993", "note": null },
                { "id": true, "note": "0a0b" }
            ])
        );
        assert!(output.starts_with("[\n{"));
    }

    #[test]
    fn json_and_sql_number_a_repeated_name() {
        let export = |format: FileFormat| {
            let exporter = Exporter::new(format, Dialect::Sqlite, names(&["id", "id", "id_2", "id"]), &[], true, "result");

            written(exporter, &[vec![number(1), number(7), number(8), number(9)]], &[ValueKind::Integer; 4])
        };

        assert_eq!(export(FileFormat::Json), "[\n{\"id\":1,\"id_3\":7,\"id_2\":8,\"id_4\":9}\n]\n");
        assert_eq!(
            export(FileFormat::Sql),
            "INSERT INTO \"result\" (\"id\", \"id_3\", \"id_2\", \"id_4\") VALUES (1, 7, 8, 9);\n"
        );
        assert_eq!(export(FileFormat::Csv), "id,id,id_2,id\r\n1,7,8,9\r\n");
    }

    #[test]
    fn json_without_rows_is_still_valid() {
        let output = encode(FileFormat::Json, Dialect::Sqlite, true, &[]);

        assert_eq!(serde_json::from_str::<serde_json::Value>(&output).unwrap(), serde_json::json!([]));
    }

    #[test]
    fn sql_writes_one_insert_per_row() {
        let rows = vec![vec![number(1), text("it's")], vec![number(2), Cell::Null]];

        assert_eq!(
            encode(FileFormat::Sql, Dialect::Sqlite, true, &rows),
            "INSERT INTO \"users\" (\"id\", \"note\") VALUES (1, 'it''s');\nINSERT INTO \"users\" (\"id\", \"note\") VALUES (2, NULL);\n"
        );
        assert_eq!(
            encode(FileFormat::Sql, Dialect::Mysql, true, &[vec![number(1), text("a\\b'c")]]),
            "INSERT INTO `users` (`id`, `note`) VALUES (1, 'a\\\\b''c');\n"
        );
    }

    #[test]
    fn sql_leaves_out_generated_columns() {
        let exporter = Exporter::new(
            FileFormat::Sql,
            Dialect::Mysql,
            names(&["id", "total", "note"]),
            &names(&["total"]),
            true,
            "orders",
        );

        assert_eq!(
            written(
                exporter,
                &[vec![number(1), number(20), text("x")]],
                &[ValueKind::Integer, ValueKind::Integer, ValueKind::Text]
            ),
            "INSERT INTO `orders` (`id`, `note`) VALUES (1, 'x');\n"
        );
    }

    #[test]
    fn sql_literals_follow_the_dialect() {
        assert_eq!(sql_literal(Dialect::Sqlite, ValueKind::Binary, &binary("89504e")), "X'89504e'");
        assert_eq!(sql_literal(Dialect::Mysql, ValueKind::Binary, &binary("89504e")), "0x89504e");
        assert_eq!(sql_literal(Dialect::Mysql, ValueKind::Binary, &binary("")), "''");
        assert_eq!(sql_literal(Dialect::Sqlite, ValueKind::Binary, &binary("")), "X''");
        assert_eq!(sql_literal(Dialect::Sqlite, ValueKind::Text, &text("ab\0cd")), "CAST(X'6162006364' AS TEXT)");
        assert_eq!(sql_literal(Dialect::Mysql, ValueKind::Text, &text("nul\0")), "'nul\\0'");
    }

    #[test]
    fn sql_leaves_numbers_text_unquoted_only_for_numeric_columns() {
        assert_eq!(sql_literal(Dialect::Mysql, ValueKind::Decimal, &text("1.50")), "1.50");
        assert_eq!(sql_literal(Dialect::Mysql, ValueKind::Integer, &text("9007199254740993")), "9007199254740993");
        assert_eq!(sql_literal(Dialect::Mysql, ValueKind::Float, &text("NaN")), "'NaN'");
        assert_eq!(sql_literal(Dialect::Mysql, ValueKind::Text, &text("12")), "'12'");
        assert_eq!(sql_literal(Dialect::Sqlite, ValueKind::Float, &text("-Infinity")), "-9e999");
        assert_eq!(sql_literal(Dialect::Sqlite, ValueKind::Text, &text("Infinity")), "'Infinity'");
        assert_eq!(
            sql_literal(Dialect::Mysql, ValueKind::Datetime, &text("2026-10-01 10:00:00")),
            "'2026-10-01 10:00:00'"
        );
    }

    #[test]
    fn recognizes_plain_numbers() {
        for good in ["0", "-12", "+3", "1.5", ".5", "5.", "1e10", "-1.5E-3"] {
            assert!(is_plain_number(good), "{good}");
        }

        for bad in ["", "-", ".", "1e", "e5", "1.2.3", "0x10", "1 2", "NaN", "Infinity"] {
            assert!(!is_plain_number(bad), "{bad}");
        }
    }

    #[test]
    fn counts_bytes_as_they_are_taken() {
        let mut exporter = Exporter::new(FileFormat::Csv, Dialect::Sqlite, names(&["a"]), &[], false, "t");
        exporter.push(&[text("abc")], &[ValueKind::Text]);

        assert_eq!(exporter.rows(), 1);
        assert_eq!(exporter.take().len(), 5);
        assert_eq!(exporter.bytes(), 5);
    }

    #[test]
    fn a_partial_file_goes_away_unless_committed() {
        let directory = tempfile::tempdir().unwrap();
        let target = directory.path().join("out.csv");

        {
            let (partial, _) = PartialFile::create(target.to_str().unwrap()).unwrap();

            assert!(partial.partial_path().exists());

            let path = partial.partial_path().to_path_buf();
            drop(partial);

            assert!(!path.exists());
        }

        let (mut partial, _) = PartialFile::create(target.to_str().unwrap()).unwrap();
        std::fs::write(&target, "old").unwrap();
        partial.commit().unwrap();
        drop(partial);

        assert!(target.exists());
        assert!(partial_files(&directory).is_empty());
    }

    fn partial_files(directory: &tempfile::TempDir) -> Vec<std::path::PathBuf> {
        std::fs::read_dir(directory.path())
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.to_string_lossy().ends_with(".partial"))
            .collect()
    }

    #[test]
    fn two_exports_to_one_file_write_partial_files_of_their_own() {
        let directory = tempfile::tempdir().unwrap();
        let target = directory.path().join("out.csv");
        let (mut first, mut first_file) = PartialFile::create(target.to_str().unwrap()).unwrap();
        let (mut second, mut second_file) = PartialFile::create(target.to_str().unwrap()).unwrap();

        assert_ne!(first.partial_path(), second.partial_path());

        std::io::Write::write_all(&mut second_file, b"second").unwrap();
        second.commit().unwrap();
        std::io::Write::write_all(&mut first_file, b"first").unwrap();
        first.commit().unwrap();

        assert_eq!(std::fs::read_to_string(&target).unwrap(), "first");
        assert!(partial_files(&directory).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_the_way_of_a_partial_file_is_left_alone() {
        // The counter must have no parallel users while the colliding filename is arranged.
        if std::env::var_os("ADECORE_TEST_PARTIAL_SYMLINK_CHILD").is_none() {
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "export::tests::a_link_in_the_way_of_a_partial_file_is_left_alone"])
                .env("ADECORE_TEST_PARTIAL_SYMLINK_CHILD", "1")
                .output()
                .unwrap();

            assert!(
                output.status.success(),
                "{}\n{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));

            return;
        }

        let directory = tempfile::tempdir().unwrap();
        let marker = directory.path().join("unrelated.txt");
        let target = directory.path().join("linked.csv");

        let collision = directory
            .path()
            .join(format!("linked.csv.{}-{}.partial", std::process::id(), NEXT_PARTIAL.load(Ordering::Relaxed)));

        std::fs::write(&marker, "must survive").unwrap();
        std::os::unix::fs::symlink(&marker, &collision).unwrap();

        let (mut partial, mut file) = PartialFile::create(target.to_str().unwrap()).unwrap();

        assert_ne!(partial.partial_path(), collision);

        std::io::Write::write_all(&mut file, b"exported").unwrap();
        partial.commit().unwrap();

        assert!(std::fs::symlink_metadata(&collision).unwrap().file_type().is_symlink());
        assert_eq!(std::fs::read_to_string(&marker).unwrap(), "must survive");
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "exported");
    }

    #[test]
    fn sqlite_literals_read_back_as_the_value_they_wrote() {
        let connection = rusqlite::Connection::open_in_memory().unwrap();
        connection.execute_batch("CREATE TABLE data(value)").unwrap();

        for cell in [binary(""), binary("00ff"), text("ab\0cd"), text("it's")] {
            let literal = sql_literal(Dialect::Sqlite, ValueKind::Text, &cell);
            connection.execute_batch(&format!("INSERT INTO data VALUES ({literal})")).unwrap();
        }

        let rows: Vec<(String, Vec<u8>)> = connection
            .prepare("SELECT typeof(value), CAST(value AS BLOB) FROM data ORDER BY rowid")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .map(|row| row.unwrap())
            .collect();

        assert_eq!(
            rows,
            vec![
                ("blob".to_string(), vec![]),
                ("blob".to_string(), vec![0, 255]),
                ("text".to_string(), b"ab\0cd".to_vec()),
                ("text".to_string(), b"it's".to_vec()),
            ]
        );
    }

    #[test]
    fn refuses_a_relative_path() {
        assert_eq!(PartialFile::create("out.csv").err().unwrap().code, crate::error::ErrorCode::InvalidRequest);
    }

    #[test]
    fn a_missing_folder_is_a_file_error() {
        let error = PartialFile::create("/no/such/folder/out.csv").err().unwrap();

        assert_eq!(error.code, crate::error::ErrorCode::FileFailed);
    }
}
