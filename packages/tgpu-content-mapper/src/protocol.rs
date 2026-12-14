//! TypeScript 7.1 Content Mappers, see typescript/schemas/contentmapper.schema.json.
//! The mapper is stateless across projects. Offsets in Oxc and in the negotiated
//! protocol are both UTF-8 bytes (independent of the editor's position encoding).

use serde_json::{Value, json};
use std::io::{self, BufRead, Write};

pub fn serve() -> io::Result<()> {
    run(io::stdin().lock(), io::stdout().lock())
}

fn run(mut input: impl BufRead, mut output: impl Write) -> io::Result<()> {
    while let Some(body) = read_message(&mut input)? {
        let response = match serde_json::from_slice::<Value>(&body) {
            Ok(request) => {
                let Some(id) = request.get("id") else {
                    continue;
                };
                match handle(&request) {
                    Ok(result) => json!({"jsonrpc": "2.0", "id": id, "result": result}),
                    Err((code, message)) => error(id, code, message),
                }
            }
            Err(_) => error(&Value::Null, -32700, "Invalid JSON"),
        };
        let body = serde_json::to_vec(&response)?;
        write!(output, "Content-Length: {}\r\n\r\n", body.len())?;
        output.write_all(&body)?;
        output.flush()?;
    }
    Ok(())
}

fn error(id: &Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
}

fn handle(request: &Value) -> Result<Value, (i32, &'static str)> {
    let params = &request["params"];
    match request["method"].as_str() {
        Some("initialize") => {
            if !params["positionEncodings"]
                .as_array()
                .is_some_and(|encodings| encodings.iter().any(|e| e == "utf-8"))
            {
                return Err((-32602, "The mapper requires UTF-8 offsets"));
            }
            Ok(json!({"positionEncoding": "utf-8", "diagnosticSource": "tgpu"}))
        }
        Some("openProject") => Ok(json!({})),
        Some("closeProject") => Ok(Value::Null),
        Some("transform") => {
            let source = params["content"]
                .as_str()
                .ok_or((-32602, "Missing content"))?;
            let result = std::panic::catch_unwind(|| crate::transform::transform(source))
                .map_err(|_| (-32603, "TypeGPU transform panicked"))?;
            Ok(json!({"extension": ".ts", "text": result.text, "mappings": result.mappings}))
        }
        _ => Err((-32601, "Unknown method")),
    }
}

fn read_message(input: &mut impl BufRead) -> io::Result<Option<Vec<u8>>> {
    let mut length = None;
    let mut line = String::new();
    loop {
        line.clear();
        if input.read_line(&mut line)? == 0 {
            return if length.is_none() {
                Ok(None)
            } else {
                Err(io::ErrorKind::UnexpectedEof.into())
            };
        }
        if line.trim().is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case("Content-Length")
        {
            length = value.trim().parse::<usize>().ok();
        }
    }
    let length = length
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "Invalid Content-Length"))?;
    let mut body = vec![0; length];
    input.read_exact(&mut body)?;
    Ok(Some(body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serves_multiple_requests_with_byte_offsets() {
        let mut input = Vec::new();
        for (method, params) in [
            (
                "initialize",
                json!({"positionEncodings": ["utf-16", "utf-8"]}),
            ),
            ("openProject", json!({"projectHandle": "p"})),
            ("unknown", json!({})),
            ("transform", json!({"content": "// ą😀"})),
            ("closeProject", json!({"projectHandle": "p"})),
        ] {
            let body = json!({"id": method, "method": method, "params": params});
            write!(
                input,
                "Content-Length: {}\r\n\r\n{body}",
                body.to_string().len()
            )
            .unwrap();
        }
        let mut output = Vec::new();
        run(input.as_slice(), &mut output).unwrap();
        let mut stream = output.as_slice();
        let mut response = || -> Value {
            let body = read_message(&mut stream).unwrap().unwrap();
            serde_json::from_slice(&body).unwrap()
        };
        assert_eq!(response()["result"]["positionEncoding"], "utf-8");
        assert_eq!(response()["result"], json!({}));
        assert_eq!(response()["error"]["code"], -32601);
        let mapped = response();
        assert_eq!(mapped["id"], "transform");
        assert_eq!(mapped["result"]["mappings"], json!([[0, 9, 0, 9, 0]]));
        assert_eq!(response()["result"], Value::Null);
    }
}
