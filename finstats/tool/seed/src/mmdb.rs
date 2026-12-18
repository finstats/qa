//! `qa-seed mmdb <out> <city|country>`: a geolocation database of invented places, in MaxMind's format, so the
//! geo stage can give finstats a real file to read; the seed only ever wrote places straight into the table, and
//! no check had handed finstats' reader a database at all.
//!
//! IPv4, 32-bit records, the data encoded as the MaxMind DB spec (2.0) has it. The places sit on the documentation
//! ranges, like every address in the suite:
//!   203.0.113.0/25   London, England, United Kingdom: every field, in English
//!   198.51.100.0/28  Oslo, Norway: the city named only in Norwegian, so a reader must fall back to the name it has
//!   192.0.2.0/24     Iceland: a country, no city, no coordinates
//! Everything else in those ranges is unknown to it. `country` writes the same places as a `QA-Country` database,
//! which finstats must refuse: only a city database can place anybody.
use std::path::Path;

#[derive(Clone)]
pub enum V {
    Str(&'static str),
    F64(f64),
    U16(u16),
    U32(u32),
    U64(u64),
    Map(Vec<(&'static str, V)>),
    Arr(Vec<V>),
}

fn control(out: &mut Vec<u8>, ty: u8, size: usize) {
    let (first, extra): (u8, Vec<u8>) = match size {
        0..29 => (size as u8, vec![]),
        29..285 => (29, vec![(size - 29) as u8]),
        285..65821 => (30, ((size - 285) as u16).to_be_bytes().to_vec()),
        _ => (31, ((size - 65821) as u32).to_be_bytes()[1..].to_vec()),
    };
    if ty <= 7 {
        out.push((ty << 5) | first);
    } else {
        out.push(first);
        out.push(ty - 7);
    }
    out.extend(extra);
}

pub fn encode(v: &V, out: &mut Vec<u8>) {
    match v {
        V::Str(s) => {
            control(out, 2, s.len());
            out.extend(s.as_bytes());
        }
        V::F64(f) => {
            control(out, 3, 8);
            out.extend(f.to_be_bytes());
        }
        // Unsigned integers are written in as few bytes as they need, as the spec asks.
        V::U16(n) => uint(out, 5, *n as u64),
        V::U32(n) => uint(out, 6, *n as u64),
        V::U64(n) => uint(out, 9, *n),
        V::Map(pairs) => {
            control(out, 7, pairs.len());
            for (k, v) in pairs {
                encode(&V::Str(k), out);
                encode(v, out);
            }
        }
        V::Arr(items) => {
            control(out, 11, items.len());
            for v in items {
                encode(v, out);
            }
        }
    }
}

fn uint(out: &mut Vec<u8>, ty: u8, n: u64) {
    let bytes = n.to_be_bytes();
    let skip = bytes.iter().take_while(|b| **b == 0).count();
    control(out, ty, 8 - skip);
    out.extend(&bytes[skip..]);
}

/// A database of the given networks, each with its record.
pub fn build(kind: &'static str, networks: &[([u8; 4], u8, V)], build_epoch: u64) -> Vec<u8> {
    // The data section first: each record once, by its offset.
    let mut data = Vec::new();
    let mut at = Vec::new();
    for (_, _, record) in networks {
        at.push(data.len() as u32);
        encode(record, &mut data);
    }
    // A binary tree over the 32 bits of an address. A record is a node, nothing (EMPTY), or a record's data offset.
    #[derive(Clone, Copy)]
    enum R {
        Node(u32),
        Empty,
        Data(u32),
    }
    let mut nodes: Vec<[R; 2]> = vec![[R::Empty, R::Empty]];
    for ((addr, prefix, _), off) in networks.iter().zip(&at) {
        let bits = u32::from_be_bytes(*addr);
        let mut node = 0usize;
        for i in 0..*prefix {
            let side = ((bits >> (31 - i)) & 1) as usize;
            if i + 1 == *prefix {
                nodes[node][side] = R::Data(*off);
            } else {
                node = match nodes[node][side] {
                    R::Node(n) => n as usize,
                    _ => {
                        nodes.push([R::Empty, R::Empty]);
                        let n = nodes.len() - 1;
                        nodes[node][side] = R::Node(n as u32);
                        n
                    }
                };
            }
        }
    }
    let count = nodes.len() as u32;
    let mut out = Vec::new();
    for pair in &nodes {
        for r in pair {
            let v = match r {
                R::Node(n) => *n,
                R::Empty => count,
                R::Data(off) => count + 16 + off,
            };
            out.extend(v.to_be_bytes());
        }
    }
    out.extend([0u8; 16]);
    out.extend(data);
    out.extend(b"\xAB\xCD\xEFMaxMind.com");
    encode(
        &V::Map(vec![
            ("binary_format_major_version", V::U16(2)),
            ("binary_format_minor_version", V::U16(0)),
            ("build_epoch", V::U64(build_epoch)),
            ("database_type", V::Str(kind)),
            ("description", V::Map(vec![("en", V::Str("finstats QA: invented places on the documentation ranges"))])),
            ("ip_version", V::U16(4)),
            ("languages", V::Arr(vec![V::Str("en"), V::Str("nb")])),
            ("node_count", V::U32(count)),
            ("record_size", V::U16(32)),
        ]),
        &mut out,
    );
    out
}

fn names(en: &'static str) -> V {
    V::Map(vec![("names", V::Map(vec![("en", V::Str(en))]))])
}

pub fn places() -> Vec<([u8; 4], u8, V)> {
    vec![
        ([203, 0, 113, 0], 25, V::Map(vec![
            ("city", names("London")),
            ("country", V::Map(vec![("iso_code", V::Str("GB")), ("names", V::Map(vec![("en", V::Str("United Kingdom")), ("nb", V::Str("Storbritannia"))]))])),
            ("location", V::Map(vec![("latitude", V::F64(51.5074)), ("longitude", V::F64(-0.1278)), ("time_zone", V::Str("Europe/London"))])),
            ("subdivisions", V::Arr(vec![names("England")])),
        ])),
        ([198, 51, 100, 0], 28, V::Map(vec![
            ("city", V::Map(vec![("names", V::Map(vec![("nb", V::Str("Oslo"))]))])),
            ("country", V::Map(vec![("iso_code", V::Str("no")), ("names", V::Map(vec![("en", V::Str("Norway"))]))])),
            ("location", V::Map(vec![("latitude", V::F64(59.9139)), ("longitude", V::F64(10.7522)), ("time_zone", V::Str("Europe/Oslo"))])),
        ])),
        ([192, 0, 2, 0], 24, V::Map(vec![("country", V::Map(vec![("iso_code", V::Str("IS")), ("names", V::Map(vec![("en", V::Str("Iceland"))]))]))])),
    ]
}

pub fn run(out: &Path, which: &str) -> crate::Result {
    let kind = match which {
        "city" => "QA-City",
        "country" => "QA-Country",
        other => return Err(format!("city or country, not {other}").into()),
    };
    std::fs::write(out, build(kind, &places(), 1_767_225_600))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::net::IpAddr;

    #[derive(serde::Deserialize, Debug, Default)]
    struct Named {
        #[serde(default)]
        names: BTreeMap<String, String>,
        #[serde(default)]
        iso_code: Option<String>,
    }
    #[derive(serde::Deserialize, Debug, Default)]
    struct Loc {
        latitude: Option<f64>,
        time_zone: Option<String>,
    }
    #[derive(serde::Deserialize, Debug)]
    struct Rec {
        #[serde(default)]
        city: Named,
        #[serde(default)]
        country: Named,
        #[serde(default)]
        location: Loc,
        #[serde(default)]
        subdivisions: Vec<Named>,
    }

    /// Read back with the very crate finstats reads with: what is written is what a reader finds.
    #[test]
    fn what_is_written_reads_back_as_maxmind_s_reader_sees_it() {
        let bytes = build("QA-City", &places(), 1_767_225_600);
        let reader = maxminddb::Reader::from_source(bytes).expect("a database the reader opens");
        assert_eq!(reader.metadata().database_type, "QA-City");
        assert_eq!(reader.metadata().build_epoch, 1_767_225_600);
        let at = |ip: &str| -> Option<Rec> { reader.lookup(ip.parse::<IpAddr>().unwrap()).ok()?.decode().ok()? };
        let london = at("203.0.113.98").expect("London");
        assert_eq!((london.city.names["en"].as_str(), london.country.iso_code.as_deref(), london.subdivisions[0].names["en"].as_str()), ("London", Some("GB"), "England"));
        assert_eq!((london.location.latitude, london.location.time_zone.as_deref()), (Some(51.5074), Some("Europe/London")));
        let oslo = at("198.51.100.7").expect("Oslo");
        assert_eq!(oslo.city.names.get("nb").map(String::as_str), Some("Oslo"));
        assert!(oslo.city.names.get("en").is_none());
        let iceland = at("192.0.2.200").expect("Iceland");
        assert_eq!((iceland.country.names["en"].as_str(), iceland.city.names.len()), ("Iceland", 0));
        // Outside the networks, and inside a range but past its prefix: unknown.
        assert!(at("203.0.113.200").is_none() && at("198.51.100.90").is_none() && at("8.8.8.8").is_none());
    }

    #[test]
    fn sizes_and_integers_are_encoded_as_the_spec_says() {
        let mut out = Vec::new();
        encode(&V::Str("abc"), &mut out);
        assert_eq!(out, [0x43, b'a', b'b', b'c']);
        out.clear();
        encode(&V::U16(0), &mut out);
        assert_eq!(out, [0xA0], "a zero takes no bytes");
        out.clear();
        encode(&V::U64(1_767_225_600), &mut out);
        assert_eq!(out, [0x04, 0x02, 0x69, 0x55, 0xB9, 0x00], "uint64 is an extended type, in four bytes here");
        out.clear();
        encode(&V::Str(Box::leak("x".repeat(40).into_boxed_str())), &mut out);
        assert_eq!(&out[..2], [0x5D, 11], "a length of 29 or more takes another byte");
    }
}
