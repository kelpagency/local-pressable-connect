"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __asyncValues = (this && this.__asyncValues) || function (o) {
    if (!Symbol.asyncIterator) throw new TypeError("Symbol.asyncIterator is not defined.");
    var m = o[Symbol.asyncIterator], i;
    return m ? m.call(o) : (o = typeof __values === "function" ? __values(o) : o[Symbol.iterator](), i = {}, verb("next"), verb("throw"), verb("return"), i[Symbol.asyncIterator] = function () { return this; }, i);
    function verb(n) { i[n] = o[n] && function (v) { return new Promise(function (resolve, reject) { v = o[n](v), settle(resolve, reject, v.done, v.value); }); }; }
    function settle(resolve, reject, d, v) { Promise.resolve(v).then(function(v) { resolve({ value: v, done: d }); }, reject); }
};
var __await = (this && this.__await) || function (v) { return this instanceof __await ? (this.v = v, this) : new __await(v); }
var __asyncGenerator = (this && this.__asyncGenerator) || function (thisArg, _arguments, generator) {
    if (!Symbol.asyncIterator) throw new TypeError("Symbol.asyncIterator is not defined.");
    var g = generator.apply(thisArg, _arguments || []), i, q = [];
    return i = {}, verb("next"), verb("throw"), verb("return"), i[Symbol.asyncIterator] = function () { return this; }, i;
    function verb(n) { if (g[n]) i[n] = function (v) { return new Promise(function (a, b) { q.push([n, v, a, b]) > 1 || resume(n, v); }); }; }
    function resume(n, v) { try { step(g[n](v)); } catch (e) { settle(q[0][3], e); } }
    function step(r) { r.value instanceof __await ? Promise.resolve(r.value.v).then(fulfill, reject) : settle(q[0][2], r); }
    function fulfill(value) { resume("next", value); }
    function reject(value) { resume("throw", value); }
    function settle(f, v) { if (f(v), q.shift(), q.length) resume(q[0][0], q[0][1]); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.prepareLocalDatabase = exports.createCollationNormalizer = exports.collationReplacements = void 0;
const fs_1 = require("fs");
const stream_1 = require("stream");
const promises_1 = require("stream/promises");
// Only these generic case/accent-insensitive MariaDB collations have a fallback.
// Other UCA variants must not silently lose language or sensitivity semantics.
const FALLBACKS = {
    utf8mb3_uca1400_ai_ci: ['utf8mb3_unicode_ci', 'utf8_unicode_ci'],
    utf8mb4_uca1400_ai_ci: ['utf8mb4_unicode_ci'],
};
function collationReplacements(supported) {
    const available = new Set(supported.toLowerCase().split(/\s+/));
    const replacements = {};
    for (const [source, candidates] of Object.entries(FALLBACKS)) {
        const target = candidates.find(candidate => available.has(candidate));
        if (!available.has(source) && target)
            replacements[source] = target;
    }
    return replacements;
}
exports.collationReplacements = collationReplacements;
// Keep lexical state between lines. Never replace text inside stored content,
// quoted identifiers, or ordinary comments, including serialized WP values.
function createCollationNormalizer(replacements) {
    let quote = '';
    let blockComment = false;
    let executableComment = false;
    let expectCollation = false;
    let changed = 0;
    return {
        get changed() { return changed; },
        line(line) {
            let result = '';
            for (let i = 0; i < line.length;) {
                const char = line[i];
                const pair = line.slice(i, i + 2);
                if (quote) {
                    result += char;
                    i++;
                    if (char === '\\' && i < line.length) {
                        result += line[i++];
                    }
                    else if (char === quote) {
                        if (line[i] === quote)
                            result += line[i++];
                        else
                            quote = '';
                    }
                    continue;
                }
                if (blockComment) {
                    if (pair === '*/') {
                        blockComment = false;
                        result += pair;
                        i += 2;
                    }
                    else {
                        result += char;
                        i++;
                    }
                    continue;
                }
                if (pair === '/*') {
                    const marker = line.slice(i).match(/^\/\*(?:!|M!)[0-9]*\s*/);
                    if (marker) {
                        executableComment = true;
                        result += marker[0];
                        i += marker[0].length;
                    }
                    else {
                        blockComment = true;
                        result += pair;
                        i += 2;
                    }
                    continue;
                }
                if (executableComment && pair === '*/') {
                    executableComment = false;
                    expectCollation = false;
                    result += pair;
                    i += 2;
                    continue;
                }
                if (char === '#' || (pair === '--' && /\s/.test(line[i + 2] || '\n'))) {
                    result += line.slice(i);
                    break;
                }
                if (/\s/.test(char) || (expectCollation && char === '=')) {
                    result += char;
                    i++;
                    continue;
                }
                const token = line.slice(i).match(expectCollation
                    ? /^(?:[a-zA-Z0-9_]+|`[a-zA-Z0-9_]+`|'[a-zA-Z0-9_]+'|"[a-zA-Z0-9_]+")/
                    : /^[a-zA-Z0-9_]+/);
                if (token) {
                    const value = token[0];
                    const name = value.replace(/^[`'"]|[`'"]$/g, '').toLowerCase();
                    const replacement = expectCollation && replacements[name];
                    result += replacement ? value.replace(new RegExp(name, 'i'), replacement) : value;
                    if (replacement)
                        changed++;
                    expectCollation = !expectCollation && name === 'collate';
                    i += value.length;
                    continue;
                }
                expectCollation = false;
                if (char === "'" || char === '"' || char === '`')
                    quote = char;
                result += char;
                i++;
            }
            return result;
        },
    };
}
exports.createCollationNormalizer = createCollationNormalizer;
function prepareLocalDatabase(source, destination, supported) {
    return __awaiter(this, void 0, void 0, function* () {
        const normalizer = createCollationNormalizer(collationReplacements(supported));
        // A SQL dump can contain raw BINARY/BLOB bytes. Latin-1 gives each byte a
        // reversible code point; UTF-8 decoding would replace invalid bytes and can
        // turn distinct binary primary keys into duplicates. Preserve line endings too.
        const input = (0, fs_1.createReadStream)(source, { encoding: 'latin1' });
        function converted() {
            return __asyncGenerator(this, arguments, function* converted_1() {
                var _a, e_1, _b, _c;
                let pending = '';
                try {
                    try {
                        for (var _d = true, input_1 = __asyncValues(input), input_1_1; input_1_1 = yield __await(input_1.next()), _a = input_1_1.done, !_a;) {
                            _c = input_1_1.value;
                            _d = false;
                            try {
                                const chunk = _c;
                                pending += chunk;
                                let start = 0;
                                let end;
                                while ((end = pending.indexOf('\n', start)) !== -1) {
                                    yield yield __await(Buffer.from(normalizer.line(pending.slice(start, end + 1)), 'latin1'));
                                    start = end + 1;
                                }
                                pending = pending.slice(start);
                            }
                            finally {
                                _d = true;
                            }
                        }
                    }
                    catch (e_1_1) { e_1 = { error: e_1_1 }; }
                    finally {
                        try {
                            if (!_d && !_a && (_b = input_1.return)) yield __await(_b.call(input_1));
                        }
                        finally { if (e_1) throw e_1.error; }
                    }
                    if (pending)
                        yield yield __await(Buffer.from(normalizer.line(pending), 'latin1'));
                }
                finally {
                    input.destroy();
                }
            });
        }
        yield (0, promises_1.pipeline)(stream_1.Readable.from(converted()), (0, fs_1.createWriteStream)(destination));
        return normalizer.changed;
    });
}
exports.prepareLocalDatabase = prepareLocalDatabase;
//# sourceMappingURL=databaseCompatibility.js.map