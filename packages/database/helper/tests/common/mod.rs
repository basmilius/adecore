#![allow(dead_code)]

use std::sync::Arc;

use adecore_database_helper::dispatcher::Dispatcher;
use serde_json::{Value, json};
use tokio::task::JoinHandle;

/// The server `ADECORE_TEST_MYSQL_URL` (`mysql://user:pass@host:port`) points at.
pub struct Target {
    pub host: String,
    pub port: u16,
    user: String,
    password: String,

    /// The one database the tests may use, when the URL names one.
    pub database: Option<String>,
}

pub fn target() -> Option<Target> {
    let url = std::env::var("ADECORE_TEST_MYSQL_URL").ok()?;
    let rest = url.strip_prefix("mysql://").expect("the URL starts with mysql://");
    let (credentials, location) = rest.rsplit_once('@').expect("the URL has credentials");
    let (address, database) = location.split_once('/').unwrap_or((location, ""));
    let (user, password) = credentials.split_once(':').unwrap_or((credentials, ""));
    let (host, port) = address.split_once(':').unwrap_or((address, "3306"));

    Some(Target {
        host: host.to_string(),
        port: port.parse().unwrap(),
        user: user.to_string(),
        password: password.to_string(),
        database: Some(database).filter(|name| !name.is_empty()).map(str::to_string),
    })
}

impl Target {
    pub fn config(&self, extra: Value) -> Value {
        let mut config = json!({ "engine": "mysql", "host": self.host, "port": self.port, "user": self.user, "password": self.password });
        config.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());

        config
    }
}

pub struct Client {
    pub dispatcher: Arc<Dispatcher>,
    next: u32,
}

impl Client {
    pub fn new() -> Self {
        Client {
            dispatcher: Arc::new(Dispatcher::new()),
            next: 0,
        }
    }

    pub fn next_id(&mut self) -> String {
        self.next += 1;

        format!("r{}", self.next)
    }

    /// Sends a request and returns the whole response.
    pub async fn request(&mut self, method: &str, params: Value) -> Value {
        let id = self.next_id();

        self.raw(&json!({ "id": id, "method": method, "params": params }).to_string()).await
    }

    /// Sends a request and returns its id and the answer still to come. The request has its place in the queue at once.
    pub fn start(&mut self, method: &str, params: Value) -> (String, JoinHandle<Value>) {
        let id = self.next_id();
        let answer = self.dispatcher.submit(&json!({ "id": id, "method": method, "params": params }).to_string());

        (id, tokio::spawn(async { serde_json::from_str(&answer.await).expect("the answer is JSON") }))
    }

    pub async fn raw(&self, line: &str) -> Value {
        serde_json::from_str(&self.dispatcher.submit(line).await).expect("the answer is JSON")
    }

    /// The result of a request that must succeed.
    pub async fn ok(&mut self, method: &str, params: Value) -> Value {
        let response = self.request(method, params).await;

        assert_eq!(response["ok"], json!(true), "{method} failed: {response}");

        response["result"].clone()
    }

    /// The error code of a request that must fail.
    pub async fn error(&mut self, method: &str, params: Value) -> Value {
        let response = self.request(method, params).await;

        assert_eq!(response["ok"], json!(false), "{method} succeeded: {response}");

        response["error"].clone()
    }

    pub async fn open(&mut self, connection: Value) -> String {
        let result = self.ok("open", json!({ "connection": connection })).await;

        result["session"].as_str().expect("a session id").to_string()
    }
}

pub mod scenarios;
