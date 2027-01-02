use std::collections::HashMap;
use std::mem::take;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use tokio::io::AsyncWriteExt;

use mysql_async::consts::{ColumnFlags, ColumnType, StatusFlags};
use mysql_async::prelude::{Protocol, Queryable};
use mysql_async::{Column, Conn, Opts, OptsBuilder, Params, QueryResult, Row, SslOpts, Value as MyValue};

use crate::cells::{ByteBudget, binary_cell, cell_to_value, elapsed_ms, float_cell, insert_id, int_cell, text_cell, uint_cell};
use crate::error::{DatabaseError, ErrorCode, Result};
use crate::export::{Exporter, PartialFile};
use crate::import::{ImportPlan, ImportReader, ImportRow, at_line, at_lines, insert_sql};
use crate::kinds::mysql_kind;
use crate::protocol::*;
use crate::quoting::{Dialect, mysql_string_literal};
use crate::splitter::{escapes_read_only, split_statements};
use crate::sql::{
    DEFAULT_EXECUTE_CELL_LIMIT, DEFAULT_EXECUTE_LIMIT, Paging, Param, PlannedStatement, TargetCheck, bare_condition, cell_sql, conflict, count_sql,
    export_query, foreign_key_action, fragment, page_sql, paging, paging_with, pick_row_key, plan_apply, plan_target_checks, resolve_cell_limit, resolve_limit,
    resolve_max_bytes, rows_sql, single_statement, sort_tables, table_kind,
};
use crate::tunnel::Tunnel as LocalTunnel;

const DIALECT: Dialect = Dialect::Mysql;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const CANCEL_DRAIN_TIMEOUT: Duration = Duration::from_secs(10);
const DEFAULT_PORT: u16 = 3306;
/// A wrong login, and one the server refuses without looking at a password, as for a user that logs in over the socket.
const ACCESS_DENIED: [u16; 2] = [1045, 1698];
const QUERY_INTERRUPTED_STATE: &str = "70100";
const UNKNOWN_TABLE_STATE: &str = "42S02";
const APPLY_SAVEPOINT: &str = "adecore_apply";
const IMPORT_SAVEPOINT: &str = "adecore_import";
/// Every row, whatever `sql_select_limit` the server has: a list of tables or columns cut short looks like a schema
/// without the rest.
const ALL_ROWS: &str = "LIMIT 18446744073709551615";
const SYSTEM_SCHEMAS: [&str; 4] = ["information_schema", "performance_schema", "mysql", "sys"];

/// Read only is a session setting on MySQL, which a statement of the person could switch back.
fn escape_refused() -> DatabaseError {
    DatabaseError::new(
        ErrorCode::ReadOnly,
        "The connection is read only. It runs no statement that makes a transaction writable, no prepared statement and no two statements as one.",
    )
}

pub struct MysqlEngine {
    connection: Conn,
    flavor: Flavor,
    read_only: bool,

    /// Kept so the listener and its processes live as long as the session.
    _tunnel: Option<LocalTunnel>,
}

/// Stops a running query of a session from a second, short-lived connection.
#[derive(Clone)]
pub struct MysqlCanceller {
    opts: Opts,
    connection_id: u32,
}

impl MysqlCanceller {
    pub fn new(opts: Opts, connection_id: u32) -> MysqlCanceller {
        MysqlCanceller { opts, connection_id }
    }

    pub async fn cancel(&self) -> Result<()> {
        let mut connection = connect_with_timeout(self.opts.clone()).await.map_err(DatabaseError::from)?;
        let outcome = connection.query_drop(format!("KILL QUERY {}", self.connection_id)).await;
        let _ = connection.disconnect().await;

        Ok(outcome?)
    }
}

enum TlsAttempt {
    Plain,
    Unverified,
    Verified,
}

/// The host and port to connect to, which is the local end of the tunnel when there is one.
fn address_of(config: &MysqlConfig, tunnel: Option<&LocalTunnel>) -> (String, u16) {
    match tunnel {
        Some(tunnel) => (tunnel.host().to_string(), tunnel.port()),
        None => (config.host.clone(), config.port.unwrap_or(DEFAULT_PORT)),
    }
}

/// Through an SSH tunnel the certificate is checked against the name the far end has; a container has no name to check.
fn verified_ssl(config: &MysqlConfig) -> SslOpts {
    match &config.tunnel {
        None => SslOpts::default(),
        Some(Tunnel::Ssh(_)) => SslOpts::default().with_danger_tls_hostname_override(Some(config.host.clone())),
        Some(Tunnel::Docker(_)) => SslOpts::default().with_danger_skip_domain_validation(true),
    }
}

fn build_opts(config: &MysqlConfig, attempt: &TlsAttempt, tunnel: Option<&LocalTunnel>) -> Opts {
    let ssl = match attempt {
        TlsAttempt::Plain => None,
        TlsAttempt::Unverified => Some(
            SslOpts::default()
                .with_danger_accept_invalid_certs(true)
                .with_danger_skip_domain_validation(true),
        ),
        TlsAttempt::Verified => Some(verified_ssl(config)),
    };

    let (host, port) = address_of(config, tunnel);

    // Found rows rather than changed rows, so an update that sets the same values still counts as a hit.
    OptsBuilder::default()
        .ip_or_hostname(host)
        .tcp_port(port)
        .socket(config.socket.clone())
        .user(Some(config.user.clone()))
        .pass(config.password.clone())
        .db_name(config.database.clone().filter(|database| !database.is_empty()))
        .ssl_opts(ssl)
        .tcp_nodelay(true)
        .client_found_rows(true)
        .into()
}

enum ConnectError {
    TimedOut,
    Failed(mysql_async::Error),
}

impl ConnectError {
    /// A rejection by the server will not change by retrying without TLS; a TLS problem might.
    fn is_worth_retrying_without_tls(&self) -> bool {
        matches!(self, ConnectError::Failed(error) if !matches!(error, mysql_async::Error::Server(_)))
    }
}

impl From<ConnectError> for DatabaseError {
    fn from(error: ConnectError) -> Self {
        match error {
            ConnectError::TimedOut => DatabaseError::connect_failed("Connecting timed out after 10 seconds."),
            ConnectError::Failed(mysql_async::Error::Server(server)) if ACCESS_DENIED.contains(&server.code) => {
                DatabaseError::new(ErrorCode::AuthFailed, server.message).with_sql_state(server.state)
            }
            ConnectError::Failed(mysql_async::Error::Server(server)) => DatabaseError::connect_failed(server.message).with_sql_state(server.state),
            ConnectError::Failed(other) => DatabaseError::connect_failed(other.to_string()),
        }
    }
}

async fn connect_with_timeout(opts: Opts) -> std::result::Result<Conn, ConnectError> {
    match tokio::time::timeout(CONNECT_TIMEOUT, Conn::new(opts)).await {
        Ok(Ok(connection)) => Ok(connection),
        Ok(Err(error)) => Err(ConnectError::Failed(error)),
        Err(_) => Err(ConnectError::TimedOut),
    }
}

fn tls_attempts(config: &MysqlConfig) -> Vec<TlsAttempt> {
    if config.socket.is_some() {
        return vec![TlsAttempt::Plain];
    }

    match config.tls {
        TlsMode::Disable => vec![TlsAttempt::Plain],
        TlsMode::Prefer => vec![TlsAttempt::Unverified, TlsAttempt::Plain],
        TlsMode::Require => vec![TlsAttempt::Unverified],
        TlsMode::Verify => vec![TlsAttempt::Verified],
    }
}

fn text_of(value: &MyValue) -> Option<String> {
    match value {
        MyValue::NULL => None,
        MyValue::Bytes(bytes) => Some(String::from_utf8_lossy(bytes).into_owned()),
        MyValue::Int(number) => Some(number.to_string()),
        MyValue::UInt(number) => Some(number.to_string()),
        MyValue::Float(number) => Some(number.to_string()),
        MyValue::Double(number) => Some(number.to_string()),
        other => Some(other.as_sql(true)),
    }
}

fn text_at(row: &Row, index: usize) -> Option<String> {
    row.as_ref(index).and_then(text_of)
}

fn number_at(row: &Row, index: usize) -> Option<i64> {
    text_at(row, index).and_then(|text| text.parse().ok())
}

/// The kind a `TABLE_TYPE` of `information_schema.TABLES` names.
fn kind_at(row: &Row, index: usize) -> TableKind {
    table_kind(text_at(row, index).unwrap_or_default().contains("VIEW"))
}

fn my_value(param: &Param) -> MyValue {
    match param {
        Param::Null => MyValue::NULL,
        Param::Int(value) => MyValue::Int(*value),
        Param::Float(value) => MyValue::Double(*value),
        Param::Text(value) => MyValue::Bytes(value.clone().into_bytes()),
        Param::Blob(value) => MyValue::Bytes(value.clone()),
    }
}

fn my_params(params: &[Param]) -> Params {
    Params::Positional(params.iter().map(my_value).collect())
}

/// The shortest decimal text of a single-precision float, so `0.1f32` does not turn into `0.10000000149`.
fn float32_cell(value: f32) -> Cell {
    float_cell(value.to_string().parse().unwrap_or(f64::from(value)))
}

fn fraction(micros: u32, decimals: u8) -> String {
    let digits = match decimals {
        1..=6 => usize::from(decimals),
        _ if micros != 0 => 6,
        _ => 0,
    };

    if digits == 0 {
        String::new()
    } else {
        format!(".{}", &format!("{micros:06}")[..digits])
    }
}

fn date_text(parts: (u16, u8, u8, u8, u8, u8, u32), column: &Column) -> String {
    let (year, month, day, hour, minute, second, micros) = parts;

    if matches!(column.column_type(), ColumnType::MYSQL_TYPE_DATE | ColumnType::MYSQL_TYPE_NEWDATE) {
        format!("{year:04}-{month:02}-{day:02}")
    } else {
        format!(
            "{year:04}-{month:02}-{day:02} {hour:02}:{minute:02}:{second:02}{}",
            fraction(micros, column.decimals())
        )
    }
}

fn time_text(negative: bool, days: u32, hours: u8, minutes: u8, seconds: u8, micros: u32, column: &Column) -> String {
    let sign = if negative { "-" } else { "" };

    format!(
        "{sign}{:02}:{minutes:02}:{seconds:02}{}",
        days * 24 + u32::from(hours),
        fraction(micros, column.decimals())
    )
}

fn bytes_cell(bytes: &[u8], column: &Column, limit: usize) -> Cell {
    use ColumnType::*;

    let as_text = || String::from_utf8_lossy(bytes);

    match column.column_type() {
        MYSQL_TYPE_TINY | MYSQL_TYPE_SHORT | MYSQL_TYPE_LONG | MYSQL_TYPE_LONGLONG | MYSQL_TYPE_INT24 | MYSQL_TYPE_YEAR => {
            let text = as_text();

            if let Ok(number) = text.parse::<i64>() {
                int_cell(number)
            } else if let Ok(number) = text.parse::<u64>() {
                uint_cell(number)
            } else {
                text_cell(&text, limit)
            }
        }
        MYSQL_TYPE_FLOAT | MYSQL_TYPE_DOUBLE => {
            let text = as_text();

            match text.parse::<f64>() {
                Ok(number) => float_cell(number),
                Err(_) => text_cell(&text, limit),
            }
        }
        // A number or a moment is never cut, since half of it is of no use to a grid.
        MYSQL_TYPE_DECIMAL
        | MYSQL_TYPE_NEWDECIMAL
        | MYSQL_TYPE_DATE
        | MYSQL_TYPE_NEWDATE
        | MYSQL_TYPE_TIME
        | MYSQL_TYPE_TIME2
        | MYSQL_TYPE_DATETIME
        | MYSQL_TYPE_DATETIME2
        | MYSQL_TYPE_TIMESTAMP
        | MYSQL_TYPE_TIMESTAMP2 => Cell::Text(as_text().into_owned()),
        MYSQL_TYPE_JSON | MYSQL_TYPE_ENUM | MYSQL_TYPE_SET => text_cell(&as_text(), limit),
        _ if is_binary(column) => binary_cell(bytes, limit),
        _ => text_cell(&as_text(), limit),
    }
}

fn is_binary(column: &Column) -> bool {
    column.character_set() == 63
        || matches!(
            column.column_type(),
            ColumnType::MYSQL_TYPE_BIT | ColumnType::MYSQL_TYPE_GEOMETRY | ColumnType::MYSQL_TYPE_VECTOR
        )
}

fn cell_of(value: MyValue, column: &Column, limit: usize) -> Cell {
    match value {
        MyValue::NULL => Cell::Null,
        MyValue::Int(number) => int_cell(number),
        MyValue::UInt(number) => uint_cell(number),
        MyValue::Float(number) => float32_cell(number),
        MyValue::Double(number) => float_cell(number),
        MyValue::Date(year, month, day, hour, minute, second, micros) => Cell::Text(date_text((year, month, day, hour, minute, second, micros), column)),
        MyValue::Time(negative, days, hours, minutes, seconds, micros) => Cell::Text(time_text(negative, days, hours, minutes, seconds, micros, column)),
        MyValue::Bytes(bytes) => bytes_cell(&bytes, column, limit),
    }
}

enum BlobSize {
    Tiny,
    Regular,
    Medium,
    Long,
}

/// The protocol reports every blob and text type as one; the declared length tells them apart.
/// A multi-byte character set multiplies the lengths, so the bounds sit between the products.
fn blob_size(column: &Column) -> BlobSize {
    match column.column_length() {
        4_294_967_295.. => BlobSize::Long,
        16_777_215.. => BlobSize::Medium,
        65_535.. => BlobSize::Regular,
        _ => BlobSize::Tiny,
    }
}

/// The name the protocol reports for a column's type, such as `VARCHAR` or `BIGINT`.
fn type_name(column: &Column) -> &'static str {
    use ColumnType::*;

    let binary = column.character_set() == 63;

    match column.column_type() {
        MYSQL_TYPE_DECIMAL | MYSQL_TYPE_NEWDECIMAL => "DECIMAL",
        MYSQL_TYPE_TINY => "TINYINT",
        MYSQL_TYPE_SHORT => "SMALLINT",
        MYSQL_TYPE_INT24 => "MEDIUMINT",
        MYSQL_TYPE_LONG => "INT",
        MYSQL_TYPE_LONGLONG => "BIGINT",
        MYSQL_TYPE_FLOAT => "FLOAT",
        MYSQL_TYPE_DOUBLE => "DOUBLE",
        MYSQL_TYPE_NULL => "NULL",
        MYSQL_TYPE_TIMESTAMP | MYSQL_TYPE_TIMESTAMP2 => "TIMESTAMP",
        MYSQL_TYPE_DATE | MYSQL_TYPE_NEWDATE => "DATE",
        MYSQL_TYPE_TIME | MYSQL_TYPE_TIME2 => "TIME",
        MYSQL_TYPE_DATETIME | MYSQL_TYPE_DATETIME2 => "DATETIME",
        MYSQL_TYPE_YEAR => "YEAR",
        MYSQL_TYPE_BIT => "BIT",
        MYSQL_TYPE_JSON => "JSON",
        MYSQL_TYPE_ENUM => "ENUM",
        MYSQL_TYPE_SET => "SET",
        MYSQL_TYPE_VECTOR => "VECTOR",
        MYSQL_TYPE_TINY_BLOB if binary => "TINYBLOB",
        MYSQL_TYPE_TINY_BLOB => "TINYTEXT",
        MYSQL_TYPE_MEDIUM_BLOB if binary => "MEDIUMBLOB",
        MYSQL_TYPE_MEDIUM_BLOB => "MEDIUMTEXT",
        MYSQL_TYPE_LONG_BLOB if binary => "LONGBLOB",
        MYSQL_TYPE_LONG_BLOB => "LONGTEXT",
        MYSQL_TYPE_BLOB => match (blob_size(column), binary) {
            (BlobSize::Tiny, true) => "TINYBLOB",
            (BlobSize::Tiny, false) => "TINYTEXT",
            (BlobSize::Regular, true) => "BLOB",
            (BlobSize::Regular, false) => "TEXT",
            (BlobSize::Medium, true) => "MEDIUMBLOB",
            (BlobSize::Medium, false) => "MEDIUMTEXT",
            (BlobSize::Long, true) => "LONGBLOB",
            (BlobSize::Long, false) => "LONGTEXT",
        },
        MYSQL_TYPE_VARCHAR | MYSQL_TYPE_VAR_STRING if binary => "VARBINARY",
        MYSQL_TYPE_VARCHAR | MYSQL_TYPE_VAR_STRING => "VARCHAR",
        MYSQL_TYPE_STRING if column.flags().contains(ColumnFlags::ENUM_FLAG) => "ENUM",
        MYSQL_TYPE_STRING if column.flags().contains(ColumnFlags::SET_FLAG) => "SET",
        MYSQL_TYPE_STRING if binary => "BINARY",
        MYSQL_TYPE_STRING => "CHAR",
        MYSQL_TYPE_GEOMETRY => "GEOMETRY",
        _ => "",
    }
}

fn kind_of(column: &Column) -> ValueKind {
    use ColumnType::*;

    match column.column_type() {
        MYSQL_TYPE_TINY | MYSQL_TYPE_SHORT | MYSQL_TYPE_INT24 | MYSQL_TYPE_LONG | MYSQL_TYPE_LONGLONG | MYSQL_TYPE_YEAR => ValueKind::Integer,
        MYSQL_TYPE_DECIMAL | MYSQL_TYPE_NEWDECIMAL => ValueKind::Decimal,
        MYSQL_TYPE_FLOAT | MYSQL_TYPE_DOUBLE => ValueKind::Float,
        MYSQL_TYPE_DATE | MYSQL_TYPE_NEWDATE => ValueKind::Date,
        MYSQL_TYPE_TIME | MYSQL_TYPE_TIME2 => ValueKind::Time,
        MYSQL_TYPE_DATETIME | MYSQL_TYPE_DATETIME2 | MYSQL_TYPE_TIMESTAMP | MYSQL_TYPE_TIMESTAMP2 => ValueKind::Datetime,
        MYSQL_TYPE_JSON => ValueKind::Json,
        MYSQL_TYPE_NULL | MYSQL_TYPE_UNKNOWN | MYSQL_TYPE_TYPED_ARRAY => ValueKind::Other,
        _ if is_binary(column) => ValueKind::Binary,
        _ => ValueKind::Text,
    }
}

fn result_columns(columns: &[Column]) -> Vec<ResultColumn> {
    columns
        .iter()
        .map(|column| ResultColumn {
            name: column.name_str().into_owned(),
            column_type: type_name(column).to_string(),
            kind: kind_of(column),
            source: ColumnSource::of(&column.schema_str(), &column.org_table_str(), &column.org_name_str()),
        })
        .collect()
}

type ResultSet = (Vec<ResultColumn>, Vec<Vec<Cell>>, bool);

/// The next result set of a procedure call carries its own columns.
fn starts_another_set(expected: Option<&Arc<[Column]>>, row: &Row) -> bool {
    expected.is_some_and(|expected| !Arc::ptr_eq(expected, &row.columns()))
}

fn row_cells(row: Row, columns: &[Column], cell_limit: usize) -> Vec<Cell> {
    row.unwrap()
        .into_iter()
        .zip(columns)
        .map(|(value, column)| cell_of(value, column, cell_limit))
        .collect()
}

/// Reads at most `limit` rows of the current result set, and no more than the budget holds, and notes whether another
/// one waited behind them.
async fn read_set<P: Protocol>(result: &mut QueryResult<'_, '_, P>, limit: usize, cell_limit: usize, budget: &mut ByteBudget) -> Result<ResultSet> {
    let columns: Vec<Column> = result.columns_ref().to_vec();
    let expected = result.columns();
    let mut rows = Vec::new();
    let mut has_more = false;

    while let Some(row) = result.next().await? {
        if starts_another_set(expected.as_ref(), &row) {
            break;
        }

        if rows.len() == limit {
            has_more = true;

            break;
        }

        let cells = row_cells(row, &columns, cell_limit);

        if !budget.admit(&cells, rows.is_empty()) {
            has_more = true;

            break;
        }

        rows.push(cells);
    }

    Ok((result_columns(&columns), rows, has_more))
}

/// Writes the rows of the first result set to the file, and what the format closes with.
async fn write_export<P: Protocol>(
    mut result: QueryResult<'_, '_, P>,
    mut file: tokio::fs::File,
    params: &ExportParams,
    table_name: &str,
    generated: &[String],
    cancelled: &AtomicBool,
) -> Result<Exporter> {
    let columns: Vec<Column> = result.columns_ref().to_vec();

    if columns.is_empty() {
        result.drop_result().await?;

        return Err(DatabaseError::unsupported("The statement returns no rows to export."));
    }

    let expected = result.columns();
    let names = columns.iter().map(|column| column.name_str().into_owned()).collect();
    let kinds: Vec<ValueKind> = columns.iter().map(kind_of).collect();
    let mut exporter = Exporter::new(params.format, DIALECT, names, generated, params.header.unwrap_or(true), table_name);

    while let Some(row) = result.next().await? {
        if starts_another_set(expected.as_ref(), &row) {
            break;
        }

        if cancelled.load(Ordering::SeqCst) {
            // The server is told to stop, but the rest of the result is still in flight and would fail the next request.
            let _ = tokio::time::timeout(CANCEL_DRAIN_TIMEOUT, result.drop_result()).await;

            return Err(DatabaseError::cancelled());
        }

        exporter.push(&row_cells(row, &columns, usize::MAX), &kinds);

        if exporter.is_full() {
            file.write_all(&exporter.take()).await?;
        }
    }

    result.drop_result().await?;
    exporter.finish();
    file.write_all(&exporter.take()).await?;
    file.flush().await?;

    Ok(exporter)
}

fn default_expression(flavor: Flavor, raw: Option<String>, extra: &str, data_type: &str) -> Option<String> {
    let raw = raw?;

    if flavor == Flavor::Mariadb {
        return if raw == "NULL" { None } else { Some(raw) };
    }

    let is_expression = extra.to_lowercase().contains("default_generated");
    let is_number = matches!(mysql_kind(data_type), ValueKind::Integer | ValueKind::Decimal | ValueKind::Float) && raw.parse::<f64>().is_ok();
    let is_bit_literal = data_type == "bit" && raw.starts_with("b'");

    Some(if is_expression || is_number || is_bit_literal {
        raw
    } else {
        mysql_string_literal(&raw)
    })
}

fn is_generated(extra: &str) -> bool {
    let lower = extra.to_lowercase();

    lower.contains("virtual") || lower.contains("stored generated") || lower.contains("persistent")
}

/// The place of `TABLE_NAME` in the rows of the view it belongs to.
const COLUMNS_TABLE: usize = 7;
const INDEXES_TABLE: usize = 3;
const CHECKS_TABLE: usize = 2;
const TRIGGERS_TABLE: usize = 3;

/// Finds the table a row of `information_schema` belongs to. A server that ignores the case of a table name can write it
/// differently in one view than in another, so a name that no table has exactly goes to the one that only differs in case.
struct TablePlaces {
    count: usize,
    exact: HashMap<String, usize>,

    /// `None` where several tables differ only in case.
    folded: HashMap<String, Option<usize>>,
}

impl TablePlaces {
    fn new(tables: &[TableInfo]) -> TablePlaces {
        let mut places = TablePlaces {
            count: tables.len(),
            exact: HashMap::new(),
            folded: HashMap::new(),
        };

        for (index, table) in tables.iter().enumerate() {
            places.exact.insert(table.name.clone(), index);

            places
                .folded
                .entry(table.name.to_lowercase())
                .and_modify(|place| *place = None)
                .or_insert(Some(index));
        }

        places
    }

    fn of(&self, name: &str) -> Option<usize> {
        self.exact
            .get(name)
            .copied()
            .or_else(|| self.folded.get(&name.to_lowercase()).copied().flatten())
    }

    /// The rows of each table in the order they came, with the table's name at `name_at` in a row.
    fn divide(&self, rows: Vec<Row>, name_at: usize) -> Vec<Vec<Row>> {
        let mut divided: Vec<Vec<Row>> = Vec::new();
        divided.resize_with(self.count, Vec::new);

        for row in rows {
            if let Some(place) = text_at(&row, name_at).and_then(|name| self.of(&name)) {
                divided[place].push(row);
            }
        }

        divided
    }
}

/// What `information_schema` says about one table.
struct TableRows {
    columns: Vec<Row>,
    indexes: Vec<Row>,

    /// `None` where the server keeps no list of its checks.
    checks: Option<Vec<Row>>,

    triggers: Vec<Row>,
}

impl TableRows {
    /// The table without its `ddl`, which takes a query of its own.
    fn describe(self, flavor: Flavor, schema: String, name: String, kind: TableKind, foreign_keys: Vec<ForeignKeyInfo>) -> TableStructure {
        let columns = columns_of(flavor, &self.columns);
        let (indexes, primary_key, unique_candidates) = indexes_of(&self.indexes);
        let candidate_refs: Vec<&[String]> = unique_candidates.iter().map(Vec::as_slice).collect();
        let is_view = kind == TableKind::View;

        let row_key = if is_view {
            None
        } else {
            pick_row_key(&columns, &primary_key, &candidate_refs)
        };

        TableStructure {
            schema,
            name,
            kind,
            columns,
            primary_key,
            row_key,
            indexes,
            foreign_keys,
            checks: self.checks.filter(|_| !is_view).map(|rows| checks_of(&rows)),
            triggers: (!is_view).then(|| triggers_of(&self.triggers)),
            ddl: None,
        }
    }
}

/// A column of a foreign key, with the actions of the key it is part of.
struct ForeignKeyRow {
    row: Row,
    on_update: Option<String>,
    on_delete: Option<String>,
}

fn columns_of(flavor: Flavor, rows: &[Row]) -> Vec<ColumnInfo> {
    rows.iter()
        .map(|row| {
            let column_type = text_at(row, 1).unwrap_or_default();
            let extra = text_at(row, 4).unwrap_or_default();
            let data_type = text_at(row, 6).unwrap_or_default().to_lowercase();

            ColumnInfo {
                name: text_at(row, 0).unwrap_or_default(),
                kind: mysql_kind(&column_type),
                column_type,
                nullable: text_at(row, 2).is_some_and(|nullable| nullable.eq_ignore_ascii_case("YES")),
                default_value: default_expression(flavor, text_at(row, 3), &extra, &data_type),
                auto_increment: extra.to_lowercase().contains("auto_increment"),
                generated: is_generated(&extra),
                comment: text_at(row, 5).filter(|comment| !comment.is_empty()),
            }
        })
        .collect()
}

fn checks_of(rows: &[Row]) -> Vec<CheckInfo> {
    rows.iter()
        .map(|row| CheckInfo {
            name: text_at(row, 0),
            expression: bare_condition(&text_at(row, 1).unwrap_or_default()).to_string(),
        })
        .collect()
}

fn triggers_of(rows: &[Row]) -> Vec<TriggerInfo> {
    rows.iter()
        .map(|row| TriggerInfo {
            name: text_at(row, 0).unwrap_or_default(),
            timing: text_at(row, 1).unwrap_or_default().to_uppercase(),
            event: text_at(row, 2).unwrap_or_default().to_uppercase(),
            sql: None,
        })
        .collect()
}

/// The indexes, the columns of the primary key, and those of every unique index that covers whole columns.
fn indexes_of(rows: &[Row]) -> (Vec<IndexInfo>, Vec<String>, Vec<Vec<String>>) {
    struct Collected {
        name: String,
        unique: bool,
        columns: Vec<String>,
        complete: bool,
    }

    let mut collected: Vec<Collected> = Vec::new();

    for row in rows {
        let name = text_at(row, 0).unwrap_or_default();
        let column = text_at(row, 2);

        if collected.last().is_none_or(|last| last.name != name) {
            collected.push(Collected {
                name,
                unique: number_at(row, 1) == Some(0),
                columns: Vec::new(),
                complete: true,
            });
        }

        let current = collected.last_mut().expect("an index was just pushed");

        match column {
            Some(column) => current.columns.push(column),
            None => current.complete = false,
        }
    }

    collected.sort_by_key(|index| index.name != "PRIMARY");

    let primary_key = collected
        .iter()
        .find(|index| index.name == "PRIMARY")
        .map(|index| index.columns.clone())
        .unwrap_or_default();

    let candidates = collected
        .iter()
        .filter(|index| index.unique && index.name != "PRIMARY" && index.complete)
        .map(|index| index.columns.clone())
        .collect();

    let indexes = collected
        .into_iter()
        .map(|index| IndexInfo {
            primary: index.name == "PRIMARY",
            name: index.name,
            columns: index.columns,
            unique: index.unique,
            sql: None,
        })
        .collect();

    (indexes, primary_key, candidates)
}

fn foreign_keys_of(rows: &[ForeignKeyRow]) -> Vec<ForeignKeyInfo> {
    let mut keys: Vec<ForeignKeyInfo> = Vec::new();

    for ForeignKeyRow { row, on_update, on_delete } in rows {
        let name = text_at(row, 0);
        let column = text_at(row, 1).unwrap_or_default();
        let referenced_column = text_at(row, 4).unwrap_or_default();

        if let Some(last) = keys.last_mut()
            && last.name == name
        {
            last.columns.push(column);
            last.referenced_columns.push(referenced_column);

            continue;
        }

        keys.push(ForeignKeyInfo {
            name,
            columns: vec![column],
            referenced_schema: text_at(row, 2).unwrap_or_default(),
            referenced_table: text_at(row, 3).unwrap_or_default(),
            referenced_columns: vec![referenced_column],
            on_update: on_update.as_deref().and_then(foreign_key_action),
            on_delete: on_delete.as_deref().and_then(foreign_key_action),
        });
    }

    keys
}

impl MysqlEngine {
    pub async fn open(config: &MysqlConfig) -> Result<(MysqlEngine, ServerInfo, MysqlCanceller)> {
        let mut config = config.clone();

        let tunnel = match &config.tunnel {
            Some(tunnel) => {
                config.socket = None;

                Some(LocalTunnel::start(tunnel, &config.host, config.port.unwrap_or(DEFAULT_PORT)).await?)
            }
            None => None,
        };

        let attempts = tls_attempts(&config);
        let last = attempts.len() - 1;

        for (index, attempt) in attempts.iter().enumerate() {
            let opts = build_opts(&config, attempt, tunnel.as_ref());

            match connect_with_timeout(opts.clone()).await {
                Ok(connection) => return Self::finish_open(connection, opts, &config, tunnel).await,
                Err(error) => {
                    if let Some(failure) = tunnel.as_ref().and_then(LocalTunnel::failure) {
                        return Err(failure);
                    }

                    if index == last || !error.is_worth_retrying_without_tls() {
                        return Err(error.into());
                    }
                }
            }
        }

        Err(DatabaseError::connect_failed("Could not connect."))
    }

    async fn finish_open(
        mut connection: Conn,
        opts: Opts,
        config: &MysqlConfig,
        tunnel: Option<LocalTunnel>,
    ) -> Result<(MysqlEngine, ServerInfo, MysqlCanceller)> {
        let connect_failed = |e: mysql_async::Error| DatabaseError::connect_failed(e.to_string());
        let version: Option<String> = connection.query_first("SELECT VERSION()").await.map_err(connect_failed)?;
        let version = version.unwrap_or_default();
        let flavor = if version.contains("MariaDB") { Flavor::Mariadb } else { Flavor::Mysql };

        if config.read_only {
            connection.query_drop("SET SESSION TRANSACTION READ ONLY").await.map_err(connect_failed)?;
        }

        let canceller = MysqlCanceller::new(opts, connection.id());

        Ok((
            MysqlEngine {
                connection,
                flavor,
                read_only: config.read_only,
                _tunnel: tunnel,
            },
            ServerInfo { flavor, version },
            canceller,
        ))
    }

    /// The server rolls back an open transaction when the connection ends; saying so first keeps that explicit.
    pub async fn close(mut self) {
        if self.in_transaction().await {
            let _ = self.connection.query_drop("ROLLBACK").await;
        }

        let _ = self.connection.disconnect().await;
    }

    /// What the server tells about the session in every OK packet. An error clears the packet, and a ping brings a new one.
    async fn has_status(&mut self, flag: StatusFlags) -> bool {
        if self.connection.last_ok_packet().is_none() {
            let _ = self.connection.ping().await;
        }

        self.connection.last_ok_packet().is_some_and(|packet| packet.status_flags().contains(flag))
    }

    pub async fn in_transaction(&mut self) -> bool {
        self.has_status(StatusFlags::SERVER_STATUS_IN_TRANS).await
    }

    /// Whether a read only session has to refuse the statement. A script can change the SQL mode, so this asks per statement.
    async fn refuses(&mut self, statement: &str) -> bool {
        self.read_only && escapes_read_only(statement, !self.has_status(StatusFlags::SERVER_STATUS_NO_BACKSLASH_ESCAPES).await)
    }

    /// Starts a unit of work: a savepoint inside the transaction a person has open, else a transaction of its own.
    /// Returns whether it is nested.
    async fn begin_unit(&mut self, savepoint: &str) -> Result<bool> {
        let nested = self.in_transaction().await;

        if nested {
            self.connection.query_drop(format!("SAVEPOINT {savepoint}")).await?;
        } else {
            self.connection.query_drop("START TRANSACTION").await?;
        }

        Ok(nested)
    }

    async fn end_unit(&mut self, nested: bool, savepoint: &str, commit: bool) -> Result<()> {
        match (nested, commit) {
            (false, true) => self.connection.query_drop("COMMIT").await?,
            (false, false) => self.connection.query_drop("ROLLBACK").await?,
            (true, true) => self.connection.query_drop(format!("RELEASE SAVEPOINT {savepoint}")).await?,
            (true, false) => {
                self.connection.query_drop(format!("ROLLBACK TO SAVEPOINT {savepoint}")).await?;
                self.connection.query_drop(format!("RELEASE SAVEPOINT {savepoint}")).await?;
            }
        }

        Ok(())
    }

    /// Ends a unit of work that did `outcome`, undoing it when committing fails too.
    async fn conclude<T>(&mut self, nested: bool, savepoint: &str, outcome: Result<T>) -> Result<T> {
        let committed = match outcome {
            Ok(value) => self.end_unit(nested, savepoint, true).await.map(|()| value),
            Err(error) => Err(error),
        };

        if committed.is_err() {
            let _ = self.end_unit(nested, savepoint, false).await;
        }

        committed
    }

    pub async fn transaction(&mut self, action: TransactionAction) -> Result<TransactionResult> {
        let active = self.in_transaction().await;

        match action {
            TransactionAction::Begin if !active => self.connection.query_drop("START TRANSACTION").await?,
            TransactionAction::Commit if active => self.connection.query_drop("COMMIT").await?,
            TransactionAction::Rollback if active => self.connection.query_drop("ROLLBACK").await?,
            _ => {}
        }

        Ok(TransactionResult {
            active: self.in_transaction().await,
        })
    }

    pub async fn schemas(&mut self) -> Result<SchemasResult> {
        let names: Vec<String> = self
            .connection
            .query("SELECT SCHEMA_NAME FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME")
            .await?;

        Ok(SchemasResult {
            schemas: names
                .into_iter()
                .map(|name| SchemaInfo {
                    system: SYSTEM_SCHEMAS.contains(&name.to_lowercase().as_str()),
                    name,
                })
                .collect(),
        })
    }

    pub async fn tables(&mut self, schema: String) -> Result<TablesResult> {
        let rows: Vec<Row> = self
            .connection
            .exec(
                format!("SELECT TABLE_NAME, TABLE_TYPE, TABLE_ROWS, TABLE_COMMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? {ALL_ROWS}"),
                (schema,),
            )
            .await?;

        let mut tables: Vec<TableInfo> = rows
            .iter()
            .map(|row| {
                let kind = kind_at(row, 1);
                let comment = text_at(row, 3).filter(|comment| !comment.is_empty() && kind == TableKind::Table);

                TableInfo {
                    name: text_at(row, 0).unwrap_or_default(),
                    kind,
                    row_estimate: if kind == TableKind::View { None } else { number_at(row, 2) },
                    comment,
                }
            })
            .collect();

        sort_tables(&mut tables);

        Ok(TablesResult { tables })
    }

    pub async fn structure(&mut self, schema: String, table: String) -> Result<TableStructure> {
        let kind_row: Option<Row> = self
            .connection
            .exec_first(
                "SELECT TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?",
                (&schema, &table),
            )
            .await?;

        let Some(kind_row) = kind_row else {
            return Err(DatabaseError::query_failed(format!("The table or view \"{table}\" does not exist in \"{schema}\".")).with_sql_state("42S02"));
        };

        let kind = kind_at(&kind_row, 0);
        let columns = self.read_columns(&schema, Some(&table)).await?;
        let indexes = self.read_indexes(&schema, Some(&table)).await?;
        let foreign_keys = foreign_keys_of(&self.read_foreign_keys(&schema, &table).await?);

        let (checks, triggers) = if kind == TableKind::View {
            (None, Vec::new())
        } else {
            (self.read_checks(&schema, Some(&table)).await?, self.read_triggers(&schema, Some(&table)).await?)
        };

        let ddl = self.read_ddl(&schema, &table, kind).await;

        let rows = TableRows {
            columns,
            indexes,
            checks,
            triggers,
        };

        Ok(TableStructure {
            ddl,
            ..rows.describe(self.flavor, schema, table, kind, foreign_keys)
        })
    }

    /// Reads every table and view of a schema with as many queries as one of them takes, plus one per statement that
    /// `ddl` is filled with.
    pub async fn structures(&mut self, schema: String, cancelled: &AtomicBool) -> Result<StructuresResult> {
        // A cancel that lands between two queries has none to interrupt.
        let go_on = || {
            if cancelled.load(Ordering::SeqCst) {
                Err(DatabaseError::cancelled())
            } else {
                Ok(())
            }
        };

        let tables = self.tables(schema.clone()).await?.tables;
        let places = TablePlaces::new(&tables);
        go_on()?;
        let mut columns = places.divide(self.read_columns(&schema, None).await?, COLUMNS_TABLE);
        go_on()?;
        let mut indexes = places.divide(self.read_indexes(&schema, None).await?, INDEXES_TABLE);
        go_on()?;
        let mut foreign_keys = self.read_all_foreign_keys(&schema, &places).await?;
        go_on()?;
        let mut checks = self.read_checks(&schema, None).await?.map(|rows| places.divide(rows, CHECKS_TABLE));
        go_on()?;
        let mut triggers = places.divide(self.read_triggers(&schema, None).await?, TRIGGERS_TABLE);
        let mut structures = Vec::with_capacity(tables.len());

        for (index, table) in tables.into_iter().enumerate() {
            go_on()?;

            let rows = TableRows {
                columns: take(&mut columns[index]),
                indexes: take(&mut indexes[index]),
                checks: checks.as_mut().map(|checks| take(&mut checks[index])),
                triggers: take(&mut triggers[index]),
            };

            let mut structure = rows.describe(self.flavor, schema.clone(), table.name, table.kind, take(&mut foreign_keys[index]));

            if table.kind == TableKind::View || structure.columns.iter().any(|column| column.generated) {
                structure.ddl = self.read_ddl(&schema, &structure.name, table.kind).await;
            }

            structures.push(structure);
        }

        Ok(StructuresResult { structures })
    }

    /// The rows of an `information_schema` view for one table of a schema, or for all of them.
    async fn read_view(
        &mut self,
        select: &str,
        table_column: &str,
        order: &str,
        schema: &str,
        table: Option<&str>,
    ) -> std::result::Result<Vec<Row>, mysql_async::Error> {
        match table {
            Some(table) => {
                self.connection
                    .exec(format!("{select} AND {table_column} = ? ORDER BY {order} {ALL_ROWS}"), (schema, table))
                    .await
            }
            None => self.connection.exec(format!("{select} ORDER BY {order} {ALL_ROWS}"), (schema,)).await,
        }
    }

    async fn read_columns(&mut self, schema: &str, table: Option<&str>) -> Result<Vec<Row>> {
        let select = "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA, COLUMN_COMMENT, DATA_TYPE, TABLE_NAME \
                      FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?";

        Ok(self.read_view(select, "TABLE_NAME", "ORDINAL_POSITION", schema, table).await?)
    }

    async fn read_indexes(&mut self, schema: &str, table: Option<&str>) -> Result<Vec<Row>> {
        let select = "SELECT INDEX_NAME, NON_UNIQUE, COLUMN_NAME, TABLE_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ?";

        Ok(self.read_view(select, "TABLE_NAME", "INDEX_NAME, SEQ_IN_INDEX", schema, table).await?)
    }

    /// `None` where the server keeps no list of its checks, which MySQL before 8.0.16 does not.
    async fn read_checks(&mut self, schema: &str, table: Option<&str>) -> Result<Option<Vec<Row>>> {
        // A MariaDB check is named per table, a MySQL one per schema, so only MariaDB can filter the checks by table directly.
        let (select, table_column, order) = match self.flavor {
            Flavor::Mariadb => (
                "SELECT CONSTRAINT_NAME, CHECK_CLAUSE, TABLE_NAME FROM information_schema.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ?",
                "TABLE_NAME",
                "CONSTRAINT_NAME",
            ),
            Flavor::Mysql | Flavor::Sqlite => (
                "SELECT c.CONSTRAINT_NAME, c.CHECK_CLAUSE, t.TABLE_NAME FROM information_schema.TABLE_CONSTRAINTS t \
                 JOIN information_schema.CHECK_CONSTRAINTS c ON c.CONSTRAINT_SCHEMA = t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME = t.CONSTRAINT_NAME \
                 WHERE t.CONSTRAINT_TYPE = 'CHECK' AND t.TABLE_SCHEMA = ?",
                "t.TABLE_NAME",
                "c.CONSTRAINT_NAME",
            ),
        };

        match self.read_view(select, table_column, order, schema, table).await {
            Ok(rows) => Ok(Some(rows)),
            Err(mysql_async::Error::Server(server)) if server.state == UNKNOWN_TABLE_STATE => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    async fn read_triggers(&mut self, schema: &str, table: Option<&str>) -> Result<Vec<Row>> {
        let select = "SELECT TRIGGER_NAME, ACTION_TIMING, EVENT_MANIPULATION, EVENT_OBJECT_TABLE FROM information_schema.TRIGGERS \
                      WHERE EVENT_OBJECT_SCHEMA = ?";

        Ok(self.read_view(select, "EVENT_OBJECT_TABLE", "TRIGGER_NAME", schema, table).await?)
    }

    async fn read_foreign_keys(&mut self, schema: &str, table: &str) -> Result<Vec<ForeignKeyRow>> {
        // MariaDB opens every table on the server unless each view gets the schema and table as plain values. A join on
        // those columns as well makes its optimizer lose them again, so the two views join on the constraint name alone.
        let rows: Vec<Row> = self
            .connection
            .exec(
                "SELECT k.CONSTRAINT_NAME, k.COLUMN_NAME, k.REFERENCED_TABLE_SCHEMA, k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME, r.UPDATE_RULE, r.DELETE_RULE \
                 FROM information_schema.KEY_COLUMN_USAGE k \
                 JOIN information_schema.REFERENTIAL_CONSTRAINTS r \
                   ON r.CONSTRAINT_NAME = k.CONSTRAINT_NAME \
                 WHERE k.TABLE_SCHEMA = ? AND k.TABLE_NAME = ? AND r.CONSTRAINT_SCHEMA = ? AND r.TABLE_NAME = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL \
                 ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION",
                (schema, table, schema, table),
            )
            .await?;

        Ok(rows
            .into_iter()
            .map(|row| ForeignKeyRow {
                on_update: text_at(&row, 5),
                on_delete: text_at(&row, 6),
                row,
            })
            .collect())
    }

    /// The foreign keys of every table, by its place. The two views are read apart, since joining them for a whole schema
    /// has to compare the table as well: MariaDB names a key per table.
    async fn read_all_foreign_keys(&mut self, schema: &str, places: &TablePlaces) -> Result<Vec<Vec<ForeignKeyInfo>>> {
        let columns: Vec<Row> = self
            .connection
            .exec(
                format!(
                    "SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME, TABLE_NAME \
                     FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL \
                     ORDER BY CONSTRAINT_NAME, ORDINAL_POSITION {ALL_ROWS}"
                ),
                (schema,),
            )
            .await?;

        let actions: Vec<Row> = self
            .connection
            .exec(
                format!(
                    "SELECT CONSTRAINT_NAME, UPDATE_RULE, DELETE_RULE, TABLE_NAME FROM information_schema.REFERENTIAL_CONSTRAINTS \
                     WHERE CONSTRAINT_SCHEMA = ? {ALL_ROWS}"
                ),
                (schema,),
            )
            .await?;

        let actions = places.divide(actions, 3);

        Ok(places
            .divide(columns, 5)
            .into_iter()
            .zip(actions)
            .map(|(columns, actions)| {
                let actions: HashMap<Option<String>, &Row> = actions.iter().map(|row| (text_at(row, 0), row)).collect();

                let rows: Vec<ForeignKeyRow> = columns
                    .into_iter()
                    .filter_map(|row| {
                        let action = actions.get(&text_at(&row, 0))?;

                        Some(ForeignKeyRow {
                            on_update: text_at(action, 1),
                            on_delete: text_at(action, 2),
                            row,
                        })
                    })
                    .collect();

                foreign_keys_of(&rows)
            })
            .collect())
    }

    /// `None` when the server will not show the statement, which a lack of privileges can cause.
    async fn read_ddl(&mut self, schema: &str, table: &str, kind: TableKind) -> Option<String> {
        let keyword = if kind == TableKind::View { "VIEW" } else { "TABLE" };

        let row: Option<Row> = self
            .connection
            .query_first(format!("SHOW CREATE {keyword} {}", DIALECT.qualified(schema, table)))
            .await
            .ok()?;

        row.and_then(|row| text_at(&row, 1))
    }

    pub async fn rows(&mut self, params: RowsParams) -> Result<RowsResult> {
        let page = paging(params.limit, params.offset, params.cell_limit, params.max_bytes)?;
        let sql = rows_sql(DIALECT, &params.schema, &params.table, fragment(&params.r#where), fragment(&params.order_by));

        self.read_paged(sql, &page).await
    }

    /// Runs a statement whose last two placeholders are the limit and the offset of the page.
    async fn read_paged(&mut self, sql: String, page: &Paging) -> Result<RowsResult> {
        let started = Instant::now();
        let bound = Params::Positional(vec![MyValue::UInt(page.limit as u64 + 1), MyValue::UInt(page.offset)]);
        let mut result = self.connection.exec_iter(sql, bound).await?;
        let (columns, rows, has_more) = read_set(&mut result, page.limit, page.cell_limit, &mut ByteBudget::new(page.max_bytes)).await?;
        result.drop_result().await?;

        Ok(RowsResult {
            columns,
            rows,
            has_more,
            elapsed_ms: elapsed_ms(started.elapsed()),
        })
    }

    pub async fn count(&mut self, params: CountParams) -> Result<CountResult> {
        let sql = count_sql(DIALECT, &params.schema, &params.table, fragment(&params.r#where));
        // Prepared, so the `where` cannot end the statement and start another.
        let count: Option<i64> = self.connection.exec_first(sql, ()).await?;

        Ok(CountResult {
            count: count.unwrap_or_default(),
        })
    }

    pub async fn cell(&mut self, params: CellParams) -> Result<CellResult> {
        let (sql, bound) = cell_sql(DIALECT, &params.schema, &params.table, &params.column, &params.key)?;
        let mut result = self.connection.exec_iter(sql, my_params(&bound)).await?;
        let (_, mut rows, _) = read_set(&mut result, 2, usize::MAX, &mut ByteBudget::new(usize::MAX)).await?;
        result.drop_result().await?;

        match rows.len() {
            0 => Err(DatabaseError::new(ErrorCode::Conflict, "No row matches the key.")),
            1 => Ok(CellResult {
                value: cell_to_value(rows.remove(0).remove(0)),
            }),
            _ => Err(DatabaseError::new(ErrorCode::Conflict, "More than one row matches the key.")),
        }
    }

    pub async fn apply(&mut self, params: ApplyParams, cancelled: Arc<AtomicBool>) -> Result<ApplyResult> {
        if self.read_only {
            return Err(DatabaseError::read_only());
        }

        let structure = self.structure(params.schema.clone(), params.table.clone()).await?;
        let planned = plan_apply(DIALECT, &structure, &params.changes)?;
        let checks = plan_target_checks(DIALECT, &structure, &params.changes)?;

        let nested = self.begin_unit(APPLY_SAVEPOINT).await?;
        let outcome = self.run_planned(&checks, &planned, &cancelled).await;
        let affected = self.conclude(nested, APPLY_SAVEPOINT, outcome).await?;

        Ok(ApplyResult { affected })
    }

    async fn run_planned(&mut self, checks: &[TargetCheck], planned: &[PlannedStatement], cancelled: &AtomicBool) -> Result<u64> {
        for check in checks {
            if cancelled.load(Ordering::SeqCst) {
                return Err(DatabaseError::cancelled());
            }

            let found: Option<i64> = self.connection.exec_first(check.sql.as_str(), my_params(&check.params)).await?;
            let found = found.unwrap_or_default();

            if found != 1 {
                return Err(conflict(check.change, found as u64));
            }
        }

        let mut affected = 0;

        for (index, statement) in planned.iter().enumerate() {
            if cancelled.load(Ordering::SeqCst) {
                return Err(DatabaseError::cancelled());
            }

            self.connection.exec_drop(statement.sql.as_str(), my_params(&statement.params)).await?;
            let changed = self.connection.affected_rows();

            if statement.expects_one_row && changed != 1 {
                return Err(conflict(index, changed));
            }

            affected += changed;
        }

        Ok(affected)
    }

    pub async fn execute(&mut self, params: ExecuteParams, cancelled: Arc<AtomicBool>) -> Result<ExecuteResult> {
        if params.needs_transaction && !self.in_transaction().await {
            return Err(DatabaseError::no_transaction());
        }

        let limit = resolve_limit(params.limit, DEFAULT_EXECUTE_LIMIT)?;
        let cell_limit = resolve_cell_limit(params.cell_limit, DEFAULT_EXECUTE_CELL_LIMIT)?;
        // One budget for the whole script, since all of its results travel in one response.
        let mut budget = ByteBudget::new(resolve_max_bytes(params.max_bytes)?);
        // The server stops after limit + 1 rows, so a huge SELECT is never drained. Sent with the `USE` in one round trip,
        // which the server ends at the first statement that fails.
        let limit_sql = format!("SET SESSION sql_select_limit = {}", limit + 1);

        let prelude = match &params.schema {
            Some(schema) => format!("USE {}; {limit_sql}", DIALECT.quote_ident(schema)),
            None => limit_sql,
        };

        self.connection.query_drop(prelude).await?;
        let outcome = self.run_script(&params.sql, limit, cell_limit, &mut budget, &cancelled).await;
        let _ = self.connection.query_drop("SET SESSION sql_select_limit = DEFAULT").await;
        let results = outcome?;

        Ok(ExecuteResult {
            results,
            in_transaction: self.in_transaction().await,
        })
    }

    async fn run_script(
        &mut self,
        script: &str,
        limit: usize,
        cell_limit: usize,
        budget: &mut ByteBudget,
        cancelled: &AtomicBool,
    ) -> Result<Vec<StatementResult>> {
        let mut results = Vec::new();

        for statement in split_statements(script, DIALECT) {
            let started = Instant::now();

            if cancelled.load(Ordering::SeqCst) {
                results.push(StatementResult::cancelled(statement, 0.0));

                break;
            }

            if self.refuses(&statement).await {
                results.push(StatementResult::Error {
                    sql: statement,
                    error: escape_refused(),
                    elapsed_ms: elapsed_ms(started.elapsed()),
                });

                break;
            }

            match self.run_statement(&statement, limit, cell_limit, budget, started).await {
                // The server may end an interrupted read without an error (`SLEEP` does), with only some of its rows.
                Ok(StatementResult::Rows { .. }) if cancelled.load(Ordering::SeqCst) => {
                    results.push(StatementResult::cancelled(statement, elapsed_ms(started.elapsed())));

                    break;
                }
                Ok(result) => results.push(result),
                Err(error) if error.connection_lost => return Err(error),
                Err(error) if error.sql_state.as_deref() == Some(QUERY_INTERRUPTED_STATE) || cancelled.load(Ordering::SeqCst) => {
                    results.push(StatementResult::cancelled(statement, elapsed_ms(started.elapsed())));

                    break;
                }
                Err(error) => {
                    results.push(StatementResult::Error {
                        sql: statement,
                        error,
                        elapsed_ms: elapsed_ms(started.elapsed()),
                    });

                    break;
                }
            }
        }

        Ok(results)
    }

    pub async fn page(&mut self, params: PageParams) -> Result<RowsResult> {
        let page = paging_with(params.limit, params.offset, params.cell_limit, params.max_bytes, DEFAULT_EXECUTE_CELL_LIMIT)?;
        let statement = single_statement(&params.sql, DIALECT, &["SELECT", "WITH"], "A page")?;

        if let Some(schema) = &params.schema {
            self.connection.query_drop(format!("USE {}", DIALECT.quote_ident(schema))).await?;
        }

        self.read_paged(page_sql(DIALECT, &statement), &page).await
    }

    pub async fn export(&mut self, params: ExportParams, cancelled: Arc<AtomicBool>) -> Result<ExportResult> {
        let started = Instant::now();
        let (sql, table_name) = export_query(DIALECT, &params.source, params.table_name.as_deref())?;

        if let ExportSource::Query { schema, .. } = &params.source {
            if self.refuses(&sql).await {
                return Err(escape_refused());
            }

            if let Some(schema) = schema {
                self.connection.query_drop(format!("USE {}", DIALECT.quote_ident(schema))).await?;
            }
        }

        let generated = match &params.source {
            ExportSource::Table { schema, table, .. } if params.format == FileFormat::Sql => self.generated_columns(schema, table).await?,
            _ => Vec::new(),
        };

        let (mut partial, file) = PartialFile::create(&params.path)?;
        let file = tokio::fs::File::from_std(file);

        // A table is prepared, so its `where` and `orderBy` cannot end the statement and start another. A query is a statement
        // the person typed, and the server prepares only some of the statements an export takes, such as not every SHOW.
        let exporter = match &params.source {
            ExportSource::Table { .. } => write_export(self.connection.exec_iter(sql, ()).await?, file, &params, &table_name, &generated, &cancelled).await?,
            ExportSource::Query { .. } => write_export(self.connection.query_iter(sql).await?, file, &params, &table_name, &generated, &cancelled).await?,
        };

        partial.commit()?;

        Ok(ExportResult {
            rows: exporter.rows(),
            bytes: exporter.bytes(),
            elapsed_ms: elapsed_ms(started.elapsed()),
        })
    }

    async fn generated_columns(&mut self, schema: &str, table: &str) -> Result<Vec<String>> {
        let rows: Vec<(String, String)> = self
            .connection
            .exec(
                "SELECT COLUMN_NAME, EXTRA FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?",
                (schema, table),
            )
            .await?;

        Ok(rows.into_iter().filter(|(_, extra)| is_generated(extra)).map(|(name, _)| name).collect())
    }

    pub async fn import(&mut self, params: ImportParams, cancelled: Arc<AtomicBool>) -> Result<ImportResult> {
        if self.read_only {
            return Err(DatabaseError::read_only());
        }

        let started = Instant::now();
        let structure = self.structure(params.schema.clone(), params.table.clone()).await?;
        let plan = ImportPlan::new(&params.columns, &structure)?;
        let names = plan.names();
        let reader = ImportReader::open(&params, plan)?;

        let nested = self.begin_unit(IMPORT_SAVEPOINT).await?;
        let outcome = self.insert_batches(&params, &names, reader, &cancelled).await;
        let rows = self.conclude(nested, IMPORT_SAVEPOINT, outcome).await?;

        Ok(ImportResult {
            rows,
            elapsed_ms: elapsed_ms(started.elapsed()),
        })
    }

    async fn insert_batches(&mut self, params: &ImportParams, names: &[String], mut reader: ImportReader, cancelled: &AtomicBool) -> Result<u64> {
        let mut total = 0;

        loop {
            let (returned, batch) = tokio::task::spawn_blocking(move || {
                let batch = reader.next_batch();

                (reader, batch)
            })
            .await
            .map_err(|e| DatabaseError::internal(format!("The import reader failed: {e}.")))?;

            reader = returned;
            let batch = batch?;

            if batch.is_empty() {
                return Ok(total);
            }

            if cancelled.load(Ordering::SeqCst) {
                return Err(DatabaseError::cancelled());
            }

            if let Err(error) = self.insert_rows(params, names, &batch).await {
                return Err(self.locate_failure(params, names, &batch, error, cancelled).await);
            }

            total += batch.len() as u64;
        }
    }

    async fn insert_rows(&mut self, params: &ImportParams, names: &[String], rows: &[ImportRow]) -> Result<()> {
        let sql = insert_sql(DIALECT, &params.schema, &params.table, names, rows.len());

        let values: Vec<MyValue> = rows
            .iter()
            .flat_map(|row| row.values.iter())
            .map(|value| value.clone().map_or(MyValue::NULL, |text| MyValue::Bytes(text.into_bytes())))
            .collect();

        self.connection.exec_drop(sql, Params::Positional(values)).await?;

        Ok(())
    }

    /// A failed batch inserted nothing, so inserting its rows one at a time shows which line the server turns down. That takes
    /// an open transaction: a deadlock ends it, and the rows would then stay.
    async fn locate_failure(
        &mut self,
        params: &ImportParams,
        names: &[String],
        batch: &[ImportRow],
        error: DatabaseError,
        cancelled: &AtomicBool,
    ) -> DatabaseError {
        if error.connection_lost || error.sql_state.as_deref() == Some(QUERY_INTERRUPTED_STATE) {
            return error;
        }

        if let [row] = batch {
            return at_line(error, row.line);
        }

        if !self.in_transaction().await {
            return at_lines(error, batch);
        }

        for row in batch {
            if cancelled.load(Ordering::SeqCst) {
                return DatabaseError::cancelled();
            }

            if let Err(row_error) = self.insert_rows(params, names, std::slice::from_ref(row)).await {
                return at_line(row_error, row.line);
            }
        }

        at_lines(error, batch)
    }

    async fn run_statement(&mut self, sql: &str, limit: usize, cell_limit: usize, budget: &mut ByteBudget, started: Instant) -> Result<StatementResult> {
        let mut result = self.connection.query_iter(sql).await?;

        if result.columns_ref().is_empty() {
            let affected = result.affected_rows();
            let last_insert_id = result.last_insert_id().filter(|id| *id != 0).map(|id| insert_id(i128::from(id)));
            result.drop_result().await?;

            return Ok(StatementResult::Done {
                sql: sql.to_string(),
                affected,
                last_insert_id,
                elapsed_ms: elapsed_ms(started.elapsed()),
            });
        }

        let (columns, rows, has_more) = read_set(&mut result, limit, cell_limit, budget).await?;
        result.drop_result().await?;

        Ok(StatementResult::Rows {
            sql: sql.to_string(),
            columns,
            rows,
            has_more,
            elapsed_ms: elapsed_ms(started.elapsed()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_table_has_a_place_also_beside_one_of_the_same_name() {
        let table = |name: &str| TableInfo {
            name: name.to_string(),
            kind: TableKind::Table,
            row_estimate: None,
            comment: None,
        };

        let places = TablePlaces::new(&[table("orders"), table("orders"), table("Orders")]);

        assert_eq!(places.divide(Vec::new(), 0).len(), 3);
    }

    #[test]
    fn normalizes_mysql_defaults() {
        let mysql = |raw: &str, extra: &str, data_type: &str| default_expression(Flavor::Mysql, Some(raw.to_string()), extra, data_type);

        assert_eq!(mysql("draft", "", "varchar"), Some("'draft'".to_string()));
        assert_eq!(mysql("it's", "", "varchar"), Some("'it''s'".to_string()));
        assert_eq!(mysql("0", "", "int"), Some("0".to_string()));
        assert_eq!(mysql("1.50", "", "decimal"), Some("1.50".to_string()));
        assert_eq!(mysql("12", "", "varchar"), Some("'12'".to_string()));
        assert_eq!(
            mysql("CURRENT_TIMESTAMP", "DEFAULT_GENERATED", "timestamp"),
            Some("CURRENT_TIMESTAMP".to_string())
        );
        assert_eq!(mysql("b'1'", "", "bit"), Some("b'1'".to_string()));
        assert_eq!(default_expression(Flavor::Mysql, None, "", "int"), None);
    }

    #[test]
    fn keeps_mariadb_defaults_as_expressions() {
        let mariadb = |raw: Option<&str>| default_expression(Flavor::Mariadb, raw.map(String::from), "", "varchar");

        assert_eq!(mariadb(Some("'draft'")), Some("'draft'".to_string()));
        assert_eq!(mariadb(Some("current_timestamp()")), Some("current_timestamp()".to_string()));
        assert_eq!(mariadb(Some("NULL")), None);
        assert_eq!(mariadb(None), None);
    }

    #[test]
    fn a_refused_login_is_an_auth_failure() {
        let refused = |code: u16| {
            DatabaseError::from(ConnectError::Failed(mysql_async::Error::Server(mysql_async::ServerError {
                code,
                message: "Access denied for user 'root'@'localhost'".to_string(),
                state: "28000".to_string(),
            })))
        };

        assert_eq!(refused(1045).code, ErrorCode::AuthFailed);
        assert_eq!(refused(1698).code, ErrorCode::AuthFailed);
        assert_eq!(refused(1040).code, ErrorCode::ConnectFailed);
    }

    #[test]
    fn detects_generated_columns() {
        assert!(is_generated("VIRTUAL GENERATED"));
        assert!(is_generated("STORED GENERATED"));
        assert!(is_generated("PERSISTENT"));
        assert!(!is_generated("DEFAULT_GENERATED"));
        assert!(!is_generated("auto_increment"));
    }

    #[test]
    fn formats_fractions() {
        assert_eq!(fraction(0, 0), "");
        assert_eq!(fraction(120_000, 3), ".120");
        assert_eq!(fraction(123_456, 6), ".123456");
        assert_eq!(fraction(5, 31), ".000005");
    }

    #[test]
    fn single_precision_floats_keep_their_short_form() {
        assert_eq!(float32_cell(0.1), float_cell(0.1));
    }
}
