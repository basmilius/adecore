use crate::quoting::Dialect;

/// Splits a script at semicolons that sit outside strings, quoted names and comments.
///
/// A statement that holds nothing but comments is dropped, unless MySQL runs one of them (`/*! ... */`). SQLite trigger
/// bodies keep their inner semicolons. MySQL's client-side `DELIMITER` command is not understood.
pub fn split_statements(sql: &str, dialect: Dialect) -> Vec<String> {
    let bytes = sql.as_bytes();
    let mut statements = Vec::new();
    let mut start = 0;
    let mut has_content = false;
    let mut trigger = TriggerState::default();
    let mut i = 0;

    while i < bytes.len() {
        let byte = bytes[i];

        match byte {
            b' ' | b'\t' | b'\r' | b'\n' | 0x0b | 0x0c => {
                i += 1;
            }
            b'\'' | b'"' | b'`' => {
                has_content = true;
                i = skip_quoted(bytes, i, dialect == Dialect::Mysql);
            }
            b'[' if dialect == Dialect::Sqlite => {
                has_content = true;
                i = skip_past(bytes, i, b']');
            }
            b'-' if is_line_comment(bytes, i, dialect) => {
                i = skip_past(bytes, i, b'\n');
            }
            b'#' if dialect == Dialect::Mysql => {
                i = skip_past(bytes, i, b'\n');
            }
            b'/' if bytes.get(i + 1) == Some(&b'*') => {
                has_content |= dialect == Dialect::Mysql && executable_comment(bytes, i).is_some();
                i = skip_block_comment(bytes, i);
            }
            b';' => {
                if trigger.splits_here() {
                    if has_content {
                        statements.push(sql[start..i].trim().to_string());
                    }

                    start = i + 1;
                    has_content = false;
                    trigger = TriggerState::default();
                }

                i += 1;
            }
            _ if is_word_byte(byte) => {
                has_content = true;
                let end = word_end(bytes, i);

                if dialect == Dialect::Sqlite {
                    trigger.word(&sql[i..end]);
                }

                i = end;
            }
            _ => {
                has_content = true;
                i += 1;
            }
        }
    }

    if has_content {
        statements.push(sql[start..].trim().to_string());
    }

    statements
}

/// The words of a statement outside parentheses, strings, quoted names and comments, in upper case.
///
/// The server runs the inside of `/*! ... */` and `/*M! ... */`, so those words count.
pub fn top_level_words(sql: &str, dialect: Dialect) -> Vec<String> {
    words_with_depth(sql, dialect)
        .into_iter()
        .filter(|(_, depth)| *depth == 0)
        .map(|(word, _)| word)
        .collect()
}

/// The same words, with the ones inside parentheses.
pub fn all_words(sql: &str, dialect: Dialect) -> Vec<String> {
    words_with_depth(sql, dialect).into_iter().map(|(word, _)| word).collect()
}

/// Every word with the number of parentheses open around it.
fn words_with_depth(sql: &str, dialect: Dialect) -> Vec<(String, usize)> {
    let bytes = sql.as_bytes();
    let mut words = Vec::new();
    let mut depth = 0_usize;
    let mut i = 0;

    while i < bytes.len() {
        let byte = bytes[i];

        match byte {
            b'\'' | b'"' | b'`' => {
                i = skip_quoted(bytes, i, dialect == Dialect::Mysql);
            }
            b'[' if dialect == Dialect::Sqlite => {
                i = skip_past(bytes, i, b']');
            }
            b'-' if is_line_comment(bytes, i, dialect) => {
                i = skip_past(bytes, i, b'\n');
            }
            b'#' if dialect == Dialect::Mysql => {
                i = skip_past(bytes, i, b'\n');
            }
            b'*' if dialect == Dialect::Mysql && bytes.get(i + 1) == Some(&b'/') => {
                i += 2;
            }
            b'/' if bytes.get(i + 1) == Some(&b'*') => {
                i = skip_plain_comment(bytes, i, dialect);
            }
            b'(' => {
                depth += 1;
                i += 1;
            }
            b')' => {
                depth = depth.saturating_sub(1);
                i += 1;
            }
            _ if is_word_byte(byte) => {
                let end = word_end(bytes, i);

                words.push((sql[i..end].to_uppercase(), depth));
                i = end;
            }
            _ => {
                i += 1;
            }
        }
    }

    words
}

/// The first word of a statement in upper case, skipping whitespace and comments the server does not run.
pub fn first_keyword(sql: &str, dialect: Dialect) -> String {
    let bytes = sql.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        match bytes[i] {
            b' ' | b'\t' | b'\r' | b'\n' | b'(' => i += 1,
            b'-' if bytes.get(i + 1) == Some(&b'-') => i = skip_past(bytes, i, b'\n'),
            b'#' => i = skip_past(bytes, i, b'\n'),
            b'/' if bytes.get(i + 1) == Some(&b'*') => i = skip_plain_comment(bytes, i, dialect),
            _ => break,
        }
    }

    let end = bytes[i..]
        .iter()
        .position(|&candidate| !candidate.is_ascii_alphabetic())
        .map_or(bytes.len(), |offset| i + offset);

    sql[i..end].to_uppercase()
}

/// The variables that hold the access mode of a MySQL transaction; `tx_read_only` is the name MariaDB and MySQL 5 use.
const ACCESS_MODE_VARIABLES: [&str; 2] = ["TRANSACTION_READ_ONLY", "TX_READ_ONLY"];

/// Whether a MySQL statement could take a read only session out of read only: it makes a transaction read write, or it
/// runs text that only the server gets to see (`PREPARE`, `EXECUTE`).
///
/// `backslash_escapes` is off under `NO_BACKSLASH_ESCAPES`. The server then ends a string where [`split_statements`] reads
/// on, so what looks like one statement can be several to it.
pub fn escapes_read_only(statement: &str, backslash_escapes: bool) -> bool {
    let statements = mysql_tokens(statement, backslash_escapes);

    let [tokens] = statements.as_slice() else {
        return statements.len() > 1;
    };

    let assigns = tokens.iter().any(|token| token == "SET" || token == "SET_VAR");

    matches!(tokens.first().map(String::as_str), Some("PREPARE" | "EXECUTE"))
        || tokens.windows(2).any(|pair| pair[0] == "READ" && pair[1] == "WRITE")
        || (assigns && tokens.iter().any(|token| ACCESS_MODE_VARIABLES.contains(&token.as_str())))
}

/// The words, quoted names and punctuation of each statement the MySQL server finds in `sql`, in upper case, without the
/// strings and comments.
///
/// The server runs the inside of `/*! */`, `/*M! */` and `/*+ */`, so those words count. A name may be quoted with double
/// quotes under `ANSI_QUOTES`, so a double-quoted string counts as a name too.
fn mysql_tokens(sql: &str, backslash_escapes: bool) -> Vec<Vec<String>> {
    let bytes = sql.as_bytes();
    let mut statements = Vec::new();
    let mut tokens = Vec::new();
    let mut i = 0;

    while i < bytes.len() {
        let byte = bytes[i];

        match byte {
            b' ' | b'\t' | b'\r' | b'\n' | 0x0b | 0x0c => {
                i += 1;
            }
            b'\'' => {
                // A string is no word, but it still keeps the words on either side of it apart.
                tokens.push("'".to_string());
                i = skip_quoted(bytes, i, backslash_escapes);
            }
            b'`' | b'"' => {
                let end = skip_quoted(bytes, i, backslash_escapes);
                let inner_end = if end > i + 1 && bytes[end - 1] == byte { end - 1 } else { end };
                tokens.push(sql[i + 1..inner_end].to_uppercase());
                i = end;
            }
            b'-' if is_line_comment(bytes, i, Dialect::Mysql) => {
                i = skip_past(bytes, i, b'\n');
            }
            b'#' => {
                i = skip_past(bytes, i, b'\n');
            }
            b'/' if bytes.get(i + 1) == Some(&b'*') => {
                i = match executable_comment(bytes, i) {
                    Some(code) => code,
                    None if bytes.get(i + 2) == Some(&b'+') => i + 3,
                    None => skip_block_comment(bytes, i),
                };
            }
            b'*' if bytes.get(i + 1) == Some(&b'/') => {
                i += 2;
            }
            b';' => {
                statements.push(std::mem::take(&mut tokens));
                i += 1;
            }
            _ if is_word_byte(byte) => {
                let end = word_end(bytes, i);
                tokens.push(sql[i..end].to_uppercase());
                i = end;
            }
            _ => {
                tokens.push((byte as char).to_string());
                i += 1;
            }
        }
    }

    statements.push(tokens);
    statements.retain(|tokens| !tokens.is_empty());

    statements
}

fn is_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'$' || byte >= 0x80
}

fn word_end(bytes: &[u8], at: usize) -> usize {
    bytes[at..]
        .iter()
        .position(|&candidate| !is_word_byte(candidate))
        .map_or(bytes.len(), |offset| at + offset)
}

/// Whether `--` starts a comment at `at`. MySQL wants whitespace after the dashes; SQLite does not.
fn is_line_comment(bytes: &[u8], at: usize, dialect: Dialect) -> bool {
    bytes.get(at + 1) == Some(&b'-')
        && match dialect {
            Dialect::Sqlite => true,
            Dialect::Mysql => bytes.get(at + 2).is_none_or(|next| next.is_ascii_whitespace() || next.is_ascii_control()),
        }
}

/// The index after the first `end` from `at` on, or the end of the input when there is none.
fn skip_past(bytes: &[u8], at: usize, end: u8) -> usize {
    bytes[at..]
        .iter()
        .position(|&candidate| candidate == end)
        .map_or(bytes.len(), |offset| at + offset + 1)
}

fn skip_digits(bytes: &[u8], mut at: usize) -> usize {
    while bytes.get(at).is_some_and(u8::is_ascii_digit) {
        at += 1;
    }

    at
}

/// Where the code of the comment at `at` starts, behind its version number, when the server runs it: `/*! */`, or
/// `/*M! */` on MariaDB. `None` for a plain comment.
fn executable_comment(bytes: &[u8], at: usize) -> Option<usize> {
    let marker = [b"/*!".as_slice(), b"/*M!"].into_iter().find(|marker| bytes[at..].starts_with(marker))?;

    Some(skip_digits(bytes, at + marker.len()))
}

/// The index after the `*/` that closes the comment opened at `at`, or the end of the input.
fn skip_block_comment(bytes: &[u8], at: usize) -> usize {
    bytes
        .get(at + 2..)
        .and_then(|rest| rest.windows(2).position(|window| window == b"*/"))
        .map_or(bytes.len(), |offset| at + 2 + offset + 2)
}

/// The index after the comment at `at`, or where its code starts when the server runs it.
fn skip_plain_comment(bytes: &[u8], at: usize, dialect: Dialect) -> usize {
    executable_comment(bytes, at)
        .filter(|_| dialect == Dialect::Mysql)
        .unwrap_or_else(|| skip_block_comment(bytes, at))
}

/// Returns the index after the closing quote, or the end of the input for an unterminated one.
fn skip_quoted(bytes: &[u8], at: usize, backslash_escapes: bool) -> usize {
    let quote = bytes[at];
    let backslash_escapes = backslash_escapes && quote != b'`';
    let mut i = at + 1;

    while i < bytes.len() {
        if backslash_escapes && bytes[i] == b'\\' {
            i += 2;
        } else if bytes[i] == quote {
            if bytes.get(i + 1) == Some(&quote) {
                i += 2;
            } else {
                return i + 1;
            }
        } else {
            i += 1;
        }
    }

    bytes.len()
}

/// Follows `CREATE TRIGGER ... BEGIN ... END` so its inner semicolons do not end the statement.
#[derive(Default)]
struct TriggerState {
    leading: Vec<String>,
    in_body: bool,
    case_depth: u32,
    closed: bool,
}

impl TriggerState {
    fn word(&mut self, word: &str) {
        let upper = word.to_uppercase();

        if self.leading.len() < 3 {
            self.leading.push(upper.clone());
        }

        if !self.is_trigger() {
            return;
        }

        match upper.as_str() {
            "BEGIN" if !self.in_body => self.in_body = true,
            "CASE" if self.in_body => self.case_depth += 1,
            "END" if self.in_body && self.case_depth > 0 => self.case_depth -= 1,
            "END" if self.in_body => self.closed = true,
            _ => {}
        }
    }

    fn is_trigger(&self) -> bool {
        let word = |index: usize| self.leading.get(index).map(String::as_str);

        word(0) == Some("CREATE") && (word(1) == Some("TRIGGER") || (matches!(word(1), Some("TEMP" | "TEMPORARY")) && word(2) == Some("TRIGGER")))
    }

    fn splits_here(&self) -> bool {
        !self.is_trigger() || !self.in_body || self.closed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sqlite(sql: &str) -> Vec<String> {
        split_statements(sql, Dialect::Sqlite)
    }

    fn mysql(sql: &str) -> Vec<String> {
        split_statements(sql, Dialect::Mysql)
    }

    #[test]
    fn splits_on_semicolons_and_skips_empty_statements() {
        assert_eq!(sqlite("SELECT 1; ;; SELECT 2;\n"), vec!["SELECT 1", "SELECT 2"]);
        assert_eq!(sqlite("   "), Vec::<String>::new());
        assert_eq!(sqlite("SELECT 1"), vec!["SELECT 1"]);
    }

    #[test]
    fn keeps_semicolons_inside_strings_and_names() {
        assert_eq!(
            sqlite("SELECT 'a;b'; SELECT \"c;d\", [e;f], `g;h`"),
            vec!["SELECT 'a;b'", "SELECT \"c;d\", [e;f], `g;h`"]
        );
        assert_eq!(sqlite("SELECT 'it''s;'; SELECT 2"), vec!["SELECT 'it''s;'", "SELECT 2"]);
        assert_eq!(mysql("SELECT 'a;b'; SELECT `c;d`"), vec!["SELECT 'a;b'", "SELECT `c;d`"]);
    }

    #[test]
    fn brackets_only_quote_in_sqlite() {
        assert_eq!(mysql("SELECT [1; SELECT 2"), vec!["SELECT [1", "SELECT 2"]);
    }

    #[test]
    fn mysql_strings_use_backslash_escapes() {
        assert_eq!(mysql("SELECT 'a\\';b'; SELECT 2"), vec!["SELECT 'a\\';b'", "SELECT 2"]);
        assert_eq!(mysql("SELECT \"a\\\";b\"; SELECT 2"), vec!["SELECT \"a\\\";b\"", "SELECT 2"]);
        assert_eq!(sqlite("SELECT 'a\\'; SELECT 2"), vec!["SELECT 'a\\'", "SELECT 2"]);
    }

    #[test]
    fn skips_comments() {
        assert_eq!(sqlite("SELECT 1 -- a;b\n; SELECT 2 /* c;d */;"), vec!["SELECT 1 -- a;b", "SELECT 2 /* c;d */"]);
        assert_eq!(mysql("SELECT 1 # a;b\n; SELECT 2"), vec!["SELECT 1 # a;b", "SELECT 2"]);
        assert_eq!(sqlite("-- only a comment"), Vec::<String>::new());
        assert_eq!(sqlite("SELECT 1; /* trailing */ -- more"), vec!["SELECT 1"]);
    }

    #[test]
    fn keeps_a_statement_that_is_only_an_executable_comment() {
        assert_eq!(
            mysql("/*!40014 SET FOREIGN_KEY_CHECKS=0 */; DROP TABLE parent;\n/*M!100100 SET @a = 1 */;"),
            vec!["/*!40014 SET FOREIGN_KEY_CHECKS=0 */", "DROP TABLE parent", "/*M!100100 SET @a = 1 */"]
        );
        assert_eq!(mysql("/* plain */; /*+ hint */"), Vec::<String>::new());
        assert_eq!(sqlite("/*!40014 SET FOREIGN_KEY_CHECKS=0 */;"), Vec::<String>::new());
    }

    #[test]
    fn mysql_dashes_need_whitespace_to_comment() {
        assert_eq!(mysql("SELECT 1--1; SELECT 2"), vec!["SELECT 1--1", "SELECT 2"]);
        assert_eq!(mysql("SELECT 1 -- x;y\n; SELECT 2"), vec!["SELECT 1 -- x;y", "SELECT 2"]);
        assert_eq!(sqlite("SELECT 1--x;y\n; SELECT 2"), vec!["SELECT 1--x;y", "SELECT 2"]);
    }

    #[test]
    fn unterminated_quotes_run_to_the_end() {
        assert_eq!(sqlite("SELECT 'abc; SELECT 2"), vec!["SELECT 'abc; SELECT 2"]);
        assert_eq!(sqlite("SELECT 1 /* open; SELECT 2"), vec!["SELECT 1 /* open; SELECT 2"]);
    }

    #[test]
    fn keeps_sqlite_trigger_bodies_whole() {
        let sql = "CREATE TRIGGER t AFTER INSERT ON a BEGIN INSERT INTO b VALUES (CASE WHEN 1 THEN 2 END); UPDATE c SET x = 1; END; SELECT 1";

        assert_eq!(
            sqlite(sql),
            vec![
                "CREATE TRIGGER t AFTER INSERT ON a BEGIN INSERT INTO b VALUES (CASE WHEN 1 THEN 2 END); UPDATE c SET x = 1; END",
                "SELECT 1"
            ]
        );
        assert_eq!(sqlite("CREATE TEMP TRIGGER t AFTER INSERT ON a BEGIN SELECT 1; END;").len(), 1);
    }

    #[test]
    fn begin_outside_a_trigger_is_an_ordinary_statement() {
        assert_eq!(
            sqlite("BEGIN; INSERT INTO a VALUES (1); END;"),
            vec!["BEGIN", "INSERT INTO a VALUES (1)", "END"]
        );
    }

    #[test]
    fn finds_the_words_outside_parentheses() {
        assert_eq!(
            top_level_words(
                "select a, (select max(b) from c order by b limit 1) from `limit` order by a -- limit\n",
                Dialect::Mysql
            ),
            vec!["SELECT", "A", "FROM", "ORDER", "BY", "A"]
        );
        assert_eq!(
            top_level_words("WITH x AS (SELECT 1 LIMIT 1) SELECT * FROM x /* LIMIT */ ORDER BY 'LIMIT'", Dialect::Sqlite),
            vec!["WITH", "X", "AS", "SELECT", "FROM", "X", "ORDER", "BY"]
        );
        assert_eq!(
            top_level_words("SELECT 1 /*!50000 LIMIT 1 */", Dialect::Mysql),
            vec!["SELECT", "1", "LIMIT", "1"]
        );
        assert_eq!(
            top_level_words("SELECT 1 /*M!100100 LIMIT 1 */", Dialect::Mysql),
            vec!["SELECT", "1", "LIMIT", "1"]
        );
        assert_eq!(top_level_words("SELECT 1 /*! LIMIT 1 */", Dialect::Sqlite), vec!["SELECT", "1"]);
        assert_eq!(top_level_words("SELECT [limit] FROM a", Dialect::Sqlite), vec!["SELECT", "FROM", "A"]);
    }

    #[test]
    fn finds_what_takes_a_session_out_of_read_only() {
        for statement in [
            "SET SESSION TRANSACTION READ WRITE",
            "set transaction read write",
            "SET TRANSACTION ISOLATION LEVEL READ COMMITTED, READ WRITE",
            "START TRANSACTION READ WRITE",
            "START TRANSACTION WITH CONSISTENT SNAPSHOT, READ WRITE",
            "SET TRANSACTION READ/* a */WRITE",
            "SET TRANSACTION READ -- a\nWRITE",
            "SET @@session.tx_read_only = 0",
            "SET SESSION transaction_read_only = OFF",
            "SET autocommit = 1, @@transaction_read_only = 0",
            "SET @@session.`tx_read_only` = 0",
            "SET @@session.\"tx_read_only\" = 0",
            "/*!40101 SET SESSION TRANSACTION READ WRITE */",
            "/*M!100000 SET tx_read_only = 0 */",
            "SET STATEMENT tx_read_only = 0 FOR DELETE FROM t",
            "INSERT /*+ SET_VAR(transaction_read_only = 0) */ INTO t VALUES (1)",
            "PREPARE s FROM @sql",
            "EXECUTE s",
            "EXECUTE IMMEDIATE 'DELETE FROM t'",
        ] {
            assert!(escapes_read_only(statement, true), "{statement}");
        }

        for statement in [
            "SELECT 1",
            "SET SESSION TRANSACTION READ ONLY",
            "SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED",
            "START TRANSACTION",
            "SELECT @@transaction_read_only, @@tx_read_only",
            "SELECT 'READ WRITE', 'SET tx_read_only = 0'",
            "SELECT 1 -- READ WRITE",
            "SELECT 1 /* SET TRANSACTION READ WRITE */",
            "SELECT `read`, `write` FROM t",
            "SELECT read, write FROM t",
            "LOCK TABLES t READ",
            "DEALLOCATE PREPARE s",
            "SELECT 'it''s', \"unterminated",
        ] {
            assert!(!escapes_read_only(statement, true), "{statement}");
        }
    }

    #[test]
    fn finds_statements_hidden_behind_a_backslash_the_server_does_not_escape_with() {
        for statement in [
            "SELECT '\\'; SET SESSION TRANSACTION READ WRITE; DELETE FROM users; -- '",
            "SELECT \"\\\"; DELETE FROM users; -- \"",
        ] {
            assert_eq!(mysql(statement), vec![statement]);
            assert!(!escapes_read_only(statement, true), "{statement}");
            assert!(escapes_read_only(statement, false), "{statement}");
        }

        assert!(escapes_read_only("/*! SELECT 1; SET sql_mode = ''; SELECT 2 */", true));

        assert!(!escapes_read_only("SELECT 'C:\\', 'a;b', \";\"", false));
    }

    #[test]
    fn finds_the_first_keyword() {
        assert_eq!(first_keyword("  insert into a values (1)", Dialect::Sqlite), "INSERT");
        assert_eq!(first_keyword("-- hi\n/* x */ Replace into a", Dialect::Sqlite), "REPLACE");
        assert_eq!(first_keyword("(select 1)", Dialect::Sqlite), "SELECT");
        assert_eq!(first_keyword("", Dialect::Sqlite), "");
        assert_eq!(first_keyword("/*!50003 DROP */ SELECT 1", Dialect::Mysql), "DROP");
        assert_eq!(first_keyword("/*!50003 DROP */ SELECT 1", Dialect::Sqlite), "SELECT");
    }
}
