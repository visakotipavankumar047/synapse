mod schema;
mod sessions;

pub use sessions::{ImportOutcome, Repository, SessionFilter};

use std::{path::Path, time::Duration};

use rusqlite::{Connection, TransactionBehavior};

pub fn open_database(path: &Path) -> anyhow::Result<Connection> {
    let mut connection = Connection::open(path)?;
    connection.busy_timeout(Duration::from_secs(5))?;
    connection.pragma_update(None, "foreign_keys", true)?;
    let journal_mode: String =
        connection.pragma_update_and_check(None, "journal_mode", "WAL", |row| row.get(0))?;
    anyhow::ensure!(journal_mode == "wal", "SQLite could not enable WAL mode");

    let migration = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    migration.execute_batch(schema::SCHEMA)?;
    migration.commit()?;
    Ok(connection)
}

pub fn add(left: u64, right: u64) -> u64 {
    left + right
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_works() {
        let result = add(2, 2);
        assert_eq!(result, 4);
    }
}
