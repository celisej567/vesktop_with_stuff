// SPDX-License-Identifier: GPL-3.0-or-later
use serde_json::Value;
use std::io::{self, BufRead, Read};

pub const MAX_FRAME_BYTES: u64 = 16 * 1024 * 1024;

pub fn read_header(reader: &mut impl BufRead) -> io::Result<Value> {
    let mut line = Vec::new();
    reader.take(8193).read_until(b'\n', &mut line)?;
    if line.len() > 8192 || line.last() != Some(&b'\n') {
        return Err(invalid("invalid response header length"));
    }
    serde_json::from_slice(&line).map_err(|_| invalid("invalid response JSON"))
}

pub fn read_rgba(reader: &mut impl Read, header: &Value) -> io::Result<Vec<u8>> {
    let width = header["width"]
        .as_u64()
        .ok_or_else(|| invalid("missing width"))?;
    let height = header["height"]
        .as_u64()
        .ok_or_else(|| invalid("missing height"))?;
    let bytes = header["bytes"]
        .as_u64()
        .ok_or_else(|| invalid("missing byte count"))?;
    if width == 0
        || height == 0
        || width > 8192
        || height > 8192
        || bytes > MAX_FRAME_BYTES
        || bytes != width * height * 4
        || header["binary"] != true
    {
        return Err(invalid("invalid RGBA frame header"));
    }
    let mut pixels = vec![0; bytes as usize];
    reader.read_exact(&mut pixels)?;
    Ok(pixels)
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Cursor;

    #[test]
    fn reads_frame_without_consuming_next_header() {
        let mut input = Cursor::new(b"\xff\0\0\xff{\"id\":2}\n".to_vec());
        let pixels = read_rgba(
            &mut input,
            &json!({"width":1,"height":1,"bytes":4,"binary":true}),
        )
        .unwrap();
        assert_eq!(pixels, [255, 0, 0, 255]);
        assert_eq!(read_header(&mut input).unwrap()["id"], 2);
    }

    #[test]
    fn rejects_truncated_payload() {
        let error = read_rgba(
            &mut Cursor::new([1, 2]),
            &json!({"width":1,"height":1,"bytes":4,"binary":true}),
        )
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::UnexpectedEof);
    }

    #[test]
    fn rejects_invalid_sizes_before_reading() {
        for header in [
            json!({"width":8192,"height":8192,"bytes":268435456,"binary":true}),
            json!({"width":1,"height":1,"bytes":8,"binary":true}),
            json!({"width":0,"height":1,"bytes":0,"binary":true}),
            json!({"width":1,"height":1,"bytes":4,"binary":false}),
        ] {
            let mut input = Cursor::new([0; 8]);
            assert_eq!(
                read_rgba(&mut input, &header).unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
            assert_eq!(input.position(), 0);
        }
    }

    #[test]
    fn rejects_unbounded_unterminated_and_malformed_headers() {
        for bytes in [vec![b'x'; 8193], b"{}".to_vec(), b"invalid\n".to_vec()] {
            assert!(read_header(&mut Cursor::new(bytes)).is_err());
        }
    }
}
