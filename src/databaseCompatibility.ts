import { createReadStream, createWriteStream } from 'fs';
import { createInterface } from 'readline';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';

// Only these generic case/accent-insensitive MariaDB collations have a fallback.
// Other UCA variants must not silently lose language or sensitivity semantics.
const FALLBACKS = {
	utf8mb3_uca1400_ai_ci: ['utf8mb3_unicode_ci', 'utf8_unicode_ci'],
	utf8mb4_uca1400_ai_ci: ['utf8mb4_unicode_ci'],
};

export function collationReplacements (supported: string): Record<string, string> {
	const available = new Set(supported.toLowerCase().split(/\s+/));
	const replacements: Record<string, string> = {};
	for (const [source, candidates] of Object.entries(FALLBACKS)) {
		const target = candidates.find(candidate => available.has(candidate));
		if (!available.has(source) && target) replacements[source] = target;
	}
	return replacements;
}

// Keep lexical state between lines. Never replace text inside stored content,
// quoted identifiers, or ordinary comments, including serialized WP values.
export function createCollationNormalizer (replacements: Record<string, string>) {
	let quote = '';
	let blockComment = false;
	let executableComment = false;
	let expectCollation = false;
	let changed = 0;
	return {
		get changed () { return changed; },
		line (line: string): string {
			let result = '';
			for (let i = 0; i < line.length;) {
				const char = line[i];
				const pair = line.slice(i, i + 2);
				if (quote) {
					result += char; i++;
					if (char === '\\' && i < line.length) { result += line[i++]; }
					else if (char === quote) {
						if (line[i] === quote) result += line[i++];
						else quote = '';
					}
					continue;
				}
				if (blockComment) {
					if (pair === '*/') { blockComment = false; result += pair; i += 2; }
					else { result += char; i++; }
					continue;
				}
				if (pair === '/*') {
					const marker = line.slice(i).match(/^\/\*(?:!|M!)[0-9]*\s*/);
					if (marker) { executableComment = true; result += marker[0]; i += marker[0].length; }
					else { blockComment = true; result += pair; i += 2; }
					continue;
				}
				if (executableComment && pair === '*/') { executableComment = false; expectCollation = false; result += pair; i += 2; continue; }
				if (char === '#' || (pair === '--' && /\s/.test(line[i + 2] || '\n'))) { result += line.slice(i); break; }
				if (/\s/.test(char) || (expectCollation && char === '=')) { result += char; i++; continue; }
				const token = line.slice(i).match(expectCollation
					? /^(?:[a-zA-Z0-9_]+|`[a-zA-Z0-9_]+`|'[a-zA-Z0-9_]+'|"[a-zA-Z0-9_]+")/
					: /^[a-zA-Z0-9_]+/);
				if (token) {
					const value = token[0];
					const name = value.replace(/^[`'"]|[`'"]$/g, '').toLowerCase();
					const replacement = expectCollation && replacements[name];
					result += replacement ? value.replace(new RegExp(name, 'i'), replacement) : value;
					if (replacement) changed++;
					expectCollation = !expectCollation && name === 'collate';
					i += value.length; continue;
				}
				expectCollation = false;
				if (char === "'" || char === '"' || char === '`') quote = char;
				result += char; i++;
			}
			return result;
		},
	};
}

export async function prepareLocalDatabase (source: string, destination: string, supported: string): Promise<number> {
	const normalizer = createCollationNormalizer(collationReplacements(supported));
	const input = createReadStream(source);
	const lines = createInterface({ input, crlfDelay: Infinity });
	async function* converted () {
		try { for await (const line of lines) yield normalizer.line(line + '\n'); }
		finally { lines.close(); input.destroy(); }
	}
	await pipeline(Readable.from(converted()), createWriteStream(destination));
	return normalizer.changed;
}
