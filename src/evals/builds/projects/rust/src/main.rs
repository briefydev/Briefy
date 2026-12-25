//! A language of sums and products: `tally repl` answers each line, `tally build <file> <program>` compiles one.
use std::io::{self, BufRead, IsTerminal, Write};
use std::process::{Command, ExitCode};

fn product(text: &str) -> Option<i64> {
    text.split('*').map(|n| n.trim().parse::<i64>().ok()).product()
}

fn sum(text: &str) -> Option<i64> {
    text.split('+').map(product).sum()
}

fn repl() -> io::Result<()> {
    let prompt = if io::stdin().is_terminal() { "> " } else { "" };
    let mut out = io::stdout();
    write!(out, "{prompt}")?;
    out.flush()?;
    for line in io::stdin().lock().lines() {
        match sum(&line?) {
            Some(value) => writeln!(out, "{}", itoa::Buffer::new().format(value))?,
            None => writeln!(out, "not a sum")?,
        }
        write!(out, "{prompt}")?;
        out.flush()?;
    }
    Ok(())
}

fn build(file: &str, program: &str) -> io::Result<bool> {
    let text = std::fs::read_to_string(file)?;
    if sum(&text).is_none() {
        return Ok(false);
    }
    let source = format!("{program}.c");
    let code = format!(
        "#include <stdio.h>\nlong answer(void) {{ return {}; }}\nint main(void) {{ printf(\"%ld\\n\", answer()); return 0; }}\n",
        text.trim()
    );
    std::fs::write(&source, code)?;
    Ok(Command::new("cc").args(["-g", "-O0", "-o", program, &source]).status()?.success())
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let words: Vec<&str> = args.iter().map(String::as_str).collect();
    let done = match words[..] {
        ["repl"] => repl().map(|()| true),
        ["build", file, program] => build(file, program),
        _ => Ok(false),
    };
    match done {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(error) => {
            eprintln!("tally: {error}");
            ExitCode::FAILURE
        }
    }
}
