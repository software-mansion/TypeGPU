mod protocol;
mod scalars;
mod transform;

use std::io::{self, Read};

fn main() -> io::Result<()> {
    match std::env::args().nth(1).as_deref() {
        None => protocol::serve(),
        Some("--print") => {
            let mut source = String::new();
            io::stdin().read_to_string(&mut source)?;
            print!("{}", transform::transform(&source).text);
            Ok(())
        }
        _ => Err(io::Error::other(
            "usage: tgpu-content-mapper [--print < file.tgpu]",
        )),
    }
}
