const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {collationReplacements, createCollationNormalizer, prepareLocalDatabase} = require('../lib/databaseCompatibility');

async function run() {
  const supported = 'utf8_unicode_ci\tutf8\t192\nutf8mb4_unicode_ci\tutf8mb4\t224\n';
  const replacements = collationReplacements(supported);
  assert.equal(replacements.utf8mb3_uca1400_ai_ci, 'utf8_unicode_ci');
  assert.equal(collationReplacements(supported + 'utf8mb3_uca1400_ai_ci').utf8mb3_uca1400_ai_ci, undefined);
  assert.deepEqual(collationReplacements(''), {});
  const sql = [
    'CREATE TABLE `test` (`value` text COLLATE utf8mb3_uca1400_ai_ci) DEFAULT CHARSET=utf8mb3 COLLATE=utf8mb3_uca1400_ai_ci;',
    'ALTER TABLE `test` COLLATE = `utf8mb4_uca1400_ai_ci`;',
    "/*!40101 SET collation_connection = 'utf8mb3_uca1400_ai_ci' */;",
    "/*!40101 ALTER TABLE `test` COLLATE='utf8mb3_uca1400_ai_ci' */;",
    "INSERT INTO `test` VALUES ('COLLATE utf8mb3_uca1400_ai_ci', 'a\\\' COLLATE utf8mb3_uca1400_ai_ci', 'it''s COLLATE utf8mb3_uca1400_ai_ci');",
    'INSERT INTO `test` VALUES (\'s:25:"utf8mb3_uca1400_ai_ci";\');',
    '/* COLLATE utf8mb3_uca1400_ai_ci',
    'COLLATE utf8mb3_uca1400_ai_ci */',
    '-- COLLATE utf8mb3_uca1400_ai_ci',
    '# COLLATE utf8mb3_uca1400_ai_ci',
    'CREATE TABLE `COLLATE utf8mb3_uca1400_ai_ci` (`value` text);',
    "INSERT INTO `test` VALUES ('multiline",
    "COLLATE utf8mb3_uca1400_ai_ci');",
    'ALTER TABLE `test` COLLATE utf8mb4_uca1400_as_cs;',
    'ALTER TABLE `test` COLLATE',
    'utf8mb3_uca1400_ai_ci;',
  ].join('\n') + '\n';
  const normalizer = createCollationNormalizer(replacements);
  const expected = sql.split(/(?<=\n)/).map(line => normalizer.line(line)).join('');
  assert.equal(normalizer.changed, 5);
  assert.ok(expected.includes('DEFAULT CHARSET=utf8mb3 COLLATE=utf8_unicode_ci'));
  assert.ok(expected.includes('COLLATE = `utf8mb4_unicode_ci`'));
  assert.ok(expected.includes("COLLATE='utf8_unicode_ci'"));
  // Every line outside the five schema declarations is byte-for-byte unchanged.
  for (const i of [2,4,5,6,7,8,9,10,11,12,13]) assert.equal(expected.split('\n')[i], sql.split('\n')[i]);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'pressable-db-test-'));
  try {
    const input = path.join(temp, 'input.sql'), output = path.join(temp, 'output.sql');
    await fs.writeFile(input, sql);
    assert.equal(await prepareLocalDatabase(input, output, supported), 5);
    assert.equal(await fs.readFile(output, 'utf8'), expected);
    assert.equal(await fs.readFile(input, 'utf8'), sql);
    // Raw binary primary keys must remain distinct, including invalid UTF-8.
    const bytes = Buffer.from(Array.from({length: 256}, (_, i) => i));
    const binaryDump = Buffer.concat([
      Buffer.from('CREATE TABLE test (hash binary(16), payload blob) COLLATE=utf8mb3_uca1400_ai_ci;\r\n'),
      Buffer.from("INSERT INTO test VALUES ('"), Buffer.alloc(16, 0x80),
      Buffer.from("', '"), bytes, Buffer.from("');\r\n"),
      Buffer.from("INSERT INTO test VALUES ('"), Buffer.alloc(16, 0x81),
      Buffer.from("', 'café 🐙');", 'utf8'),
    ]);
    await fs.writeFile(input, binaryDump);
    assert.equal(await prepareLocalDatabase(input, output, supported), 1);
    const schemaEnd = binaryDump.indexOf(10) + 1;
    const convertedDump = await fs.readFile(output);
    const convertedEnd = convertedDump.indexOf(10) + 1;
    assert.deepEqual(convertedDump.subarray(convertedEnd), binaryDump.subarray(schemaEnd));
    assert.ok(convertedDump.subarray(0, convertedEnd).toString().endsWith('utf8_unicode_ci;\r\n'));
    // When the source collation is supported, every byte must survive unchanged.
    assert.equal(await prepareLocalDatabase(input, output, supported + ' utf8mb3_uca1400_ai_ci'), 0);
    assert.deepEqual(await fs.readFile(output), binaryDump);
    // Exercise buffers crossing the stream's default chunk boundary, and no final newline.
    const longDump = Buffer.concat([Buffer.from("INSERT INTO test VALUES ('"), Buffer.alloc(70000, 0x82), Buffer.from("');")]);
    await fs.writeFile(input, longDump);
    await prepareLocalDatabase(input, output, supported);
    assert.deepEqual(await fs.readFile(output), longDump);
    await assert.rejects(prepareLocalDatabase(path.join(temp, 'missing.sql'), output, supported), /ENOENT/);
  } finally { await fs.rm(temp, {recursive: true, force: true}); }
  console.log('Database compatibility checks passed.');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
