import { StringDecoder } from "node:string_decoder";

const ESC = "\x1b";
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const ARROWS = ["\x1b[A", "\x1b[B", "\x1b[C", "\x1b[D", "\x1b[H", "\x1b[F"];

/** Terminal display width in cells: CJK/fullwidth/emoji count as 2. */
function displayWidth(s) {
	let w = 0;
	for (const ch of s) {
		const code = ch.codePointAt(0);
		w += (
			(code >= 0x1100 && code <= 0x115F) ||
			(code >= 0x2E80 && code <= 0x303E) ||
			(code >= 0x3041 && code <= 0x33FF) ||
			(code >= 0x3400 && code <= 0x4DBF) ||
			(code >= 0x4E00 && code <= 0x9FFF) ||
			(code >= 0xA000 && code <= 0xA4CF) ||
			(code >= 0xAC00 && code <= 0xD7A3) ||
			(code >= 0xF900 && code <= 0xFAFF) ||
			(code >= 0xFE30 && code <= 0xFE6F) ||
			(code >= 0xFF00 && code <= 0xFF60) ||
			(code >= 0xFFE0 && code <= 0xFFE6) ||
			(code >= 0x1F300 && code <= 0x1F64F) ||
			(code >= 0x1F900 && code <= 0x1F9FF) ||
			(code >= 0x20000 && code <= 0x2FFFD)
		) ? 2 : 1;
	}
	return w;
}

/**
 * Minimal multi-line terminal editor over raw stdin.
 *
 * Renders a line buffer (real newlines — a pasted block becomes several lines),
 * supports arrow-key cursor movement, backspace, Ctrl+U, Home/End, and Enter to
 * submit. Bracketed paste (`\x1b[200~ … \x1b[201~`) is inserted verbatim, so its
 * newlines become real editable lines and do NOT submit. Ctrl+C resolves null
 * (cancel).
 *
 * Non-TTY is NOT supported here — the caller keeps a line-based reader for
 * piped/scripted input.
 */
export function createEditor(stdin, stdout) {
	let onInterrupt = null; // Ctrl+C while not reading (e.g. mid-turn)
	let handler = null;     // active read's data feed, or null while idle

	stdin.resume();
	stdin.on("data", (chunk) => {
		if (handler) return handler(chunk);
		if (chunk.includes(0x03)) onInterrupt?.();
	});

	function read(promptText) {
		return new Promise((resolve) => {
			const decoder = new StringDecoder("utf8");
			let lines = [""];
			let row = 0;
			let col = 0;
			let cursorTermRow = 0; // terminal row the cursor currently sits on
			let inPaste = false;
			let pasteBuf = "";
			let finished = false;
			const write = (s) => stdout.write(s);
			const promptWidth = displayWidth(promptText.replace(/\x1b\[[0-9;]*m/g, ""));
			const termWidth = Math.max(1, stdout.columns || 80);

			function lineCells(i) {
				return (i === 0 ? promptWidth : 0) + displayWidth(lines[i]);
			}
			function lineRows(i) {
				return Math.max(1, Math.ceil(lineCells(i) / termWidth));
			}
			function totalRows() {
				let t = 0;
				for (let i = 0; i < lines.length; i += 1) t += lineRows(i);
				return Math.max(1, t);
			}
			function cursorPos() {
				let r = 0;
				for (let i = 0; i < row; i += 1) r += lineRows(i);
				const offset = (row === 0 ? promptWidth : 0) + displayWidth(lines[row].slice(0, col));
				r += Math.floor(offset / termWidth);
				return { r, c: offset % termWidth };
			}

			function render() {
				// Return to the prompt line (from the cursor's current terminal row),
				// clear to end, then re-print the whole buffer.
				if (cursorTermRow > 0) write(`\x1b[${cursorTermRow}A`);
				write("\r\x1b[J");
				write(promptText + lines[0]);
				for (let i = 1; i < lines.length; i += 1) write(`\n${lines[i]}`);
				// After printing, the cursor sits just past the last character. Anchor
				// to column 0 of the current row, then move to the target position.
				write("\r");
				const pos = cursorPos();
				const up = totalRows() - 1 - pos.r;
				if (up > 0) write(`\x1b[${up}A`);
				if (pos.c > 0) write(`\x1b[${pos.c}C`);
				cursorTermRow = pos.r;
			}

			function finish(value) {
				if (finished) return;
				finished = true;
				handler = null;
				write("\n");
				resolve(value);
			}

			function insert(text) {
				// Windows terminals deliver pasted newlines as \r (or \r\n); normalize
				// them to \n so they become real editable lines.
				const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
				const parts = normalized.split("\n");
				const cur = lines[row];
				const before = cur.slice(0, col);
				const after = cur.slice(col);
				if (parts.length === 1) {
					lines[row] = before + normalized + after;
					col += normalized.length;
				} else {
					const merged = [before + parts[0], ...parts.slice(1, -1), parts[parts.length - 1] + after];
					lines.splice(row, 1, ...merged);
					row += merged.length - 1;
					col = parts[parts.length - 1].length;
				}
			}

			function backspace() {
				if (col > 0) {
					const s = lines[row];
					lines[row] = s.slice(0, col - 1) + s.slice(col);
					col -= 1;
				} else if (row > 0) {
					const prev = lines[row - 1];
					const cur = lines[row];
					lines.splice(row - 1, 2, prev + cur);
					row -= 1;
					col = prev.length;
				}
			}

			function key(seq) {
				if (seq === "\r" || seq === "\n") return finish(lines.join("\n"));
				if (seq === "\x03") return finish(null);
				if (seq === "\x7f" || seq === "\x08") { backspace(); return render(); }
				if (seq === "\x15") { lines[row] = ""; col = 0; return render(); }
				if (seq === "\x1b[A") { if (row > 0) { row -= 1; col = Math.min(col, lines[row].length); } return render(); }
				if (seq === "\x1b[B") { if (row < lines.length - 1) { row += 1; col = Math.min(col, lines[row].length); } return render(); }
				if (seq === "\x1b[C") { if (col < lines[row].length) col += 1; else if (row < lines.length - 1) { row += 1; col = 0; } return render(); }
				if (seq === "\x1b[D") { if (col > 0) col -= 1; else if (row > 0) { row -= 1; col = lines[row].length; } return render(); }
				if (seq === "\x1b[H") { col = 0; return render(); }
				if (seq === "\x1b[F") { col = lines[row].length; return render(); }
				if (seq.length > 0 && !/[\x00-\x1f\x7f]/.test(seq)) { insert(seq); return render(); }
			}

			function feed(chunk) {
				const text = decoder.write(chunk);
				let i = 0;
				while (i < text.length && !finished) {
					if (inPaste) {
						const end = text.indexOf(PASTE_END, i);
						if (end >= 0) {
							pasteBuf += text.slice(i, end);
							inPaste = false;
							insert(pasteBuf);
							pasteBuf = "";
							render();
							i = end + PASTE_END.length;
						} else {
							pasteBuf += text.slice(i);
							i = text.length;
						}
						continue;
					}
					if (text.startsWith(PASTE_START, i)) {
						inPaste = true;
						pasteBuf = "";
						i += PASTE_START.length;
						continue;
					}
					if (text[i] === ESC) {
						const rest = text.slice(i, i + 4);
						const match = ARROWS.find((s) => rest.startsWith(s));
						if (match) { key(match); i += match.length; }
						else i += 1; // unknown escape: drop the ESC byte
						continue;
					}
					const cp = text.codePointAt(i);
					const ch = String.fromCodePoint(cp);
					key(ch);
					i += ch.length;
				}
			}

			handler = feed;
			render();
		});
	}

	return {
		read,
		setInterrupt(fn) {
			onInterrupt = fn;
		}
	};
}
