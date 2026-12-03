//! Catalogue v0, host side (node `GET /api/v1/catalogue`, `catalogue_v0`).
//!
//! Read only: the node lists its own signed open-source entries and the ones
//! its settled contacts sent it, after checking every signature and licence
//! itself. This module bounds what reaches the renderer: a fixed shape, a
//! capped number of entries and capped field lengths. Nothing here pays,
//! buys or contacts a seller, and a price is display only.

use serde::{Deserialize, Serialize};

/// `/status` capability while the owner has the catalogue on.
pub const CAPABILITY: &str = "catalogue_v0";
pub const ROUTE: &str = "/catalogue";
/// The node holds at most 256 sellers × 16 entries, plus 16 of its own.
pub const MAX_ENTRIES: usize = 256 * 16 + 16;
const MAX_FIELD: usize = 512;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PriceUnit {
    Free,
    Message,
    Minute,
    Call,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Price {
    pub unit: PriceUnit,
    pub msat: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub v: u8,
    pub network: String,
    pub seller: String,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub summary: String,
    pub source_url: String,
    pub licence: String,
    pub service: String,
    pub price: Price,
    pub sig: String,
    pub own: bool,
    pub outside: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogueRead {
    pub enabled: bool,
    pub publishing: bool,
    pub outside_sellers: usize,
    pub entries: Vec<Entry>,
}

impl Entry {
    fn bounded(&self) -> bool {
        [
            &self.network,
            &self.seller,
            &self.id,
            &self.name,
            &self.summary,
            &self.source_url,
            &self.licence,
            &self.service,
            &self.sig,
        ]
        .iter()
        .all(|f| f.len() <= MAX_FIELD)
    }
}

/// The node's answer as the renderer may see it: entries over a field cap are
/// left out, and the list is capped.
pub fn parse(text: &str) -> Result<CatalogueRead, String> {
    let mut read: CatalogueRead =
        serde_json::from_str(text).map_err(|_| "catalogue: unexpected answer from the node".to_string())?;
    read.entries.retain(Entry::bounded);
    read.entries.truncate(MAX_ENTRIES);
    Ok(read)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(name: &str) -> serde_json::Value {
        serde_json::json!({
            "v": 1, "network": "signet", "seller": "ab".repeat(32), "id": "voice-notes",
            "name": name, "summary": "", "source_url": "https://example.org/x", "licence": "MIT",
            "service": "messages", "price": {"unit": "message", "msat": 2000},
            "sig": "cd".repeat(64), "own": false, "outside": true
        })
    }

    #[test]
    fn parses_the_node_answer() {
        let body = serde_json::json!({"enabled": true, "publishing": false, "outside_sellers": 1, "entries": [entry("Voice notes")]});
        let read = parse(&body.to_string()).unwrap();
        assert!(read.enabled);
        assert_eq!(read.entries.len(), 1);
        assert_eq!(read.entries[0].price, Price { unit: PriceUnit::Message, msat: 2000 });
    }

    #[test]
    fn oversized_entries_are_left_out() {
        let body = serde_json::json!({"enabled": true, "publishing": false, "outside_sellers": 1,
            "entries": [entry(&"n".repeat(MAX_FIELD + 1)), entry("ok")]});
        let read = parse(&body.to_string()).unwrap();
        assert_eq!(read.entries.len(), 1);
        assert_eq!(read.entries[0].name, "ok");
    }

    #[test]
    fn unknown_price_units_and_garbage_are_refused() {
        let mut bad = entry("x");
        bad["price"]["unit"] = "forever".into();
        let body = serde_json::json!({"enabled": true, "publishing": false, "outside_sellers": 0, "entries": [bad]});
        assert!(parse(&body.to_string()).is_err());
        assert!(parse("not json").is_err());
    }
}
