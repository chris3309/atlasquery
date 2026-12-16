import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyEdit, bracketPairs, commentMarker, indentLines, lineOf, lineStarts, matchBracket, newlineEdit, outdentLines,
  overpassErrorLine, position, shrinkEdit, tabEdit, toggleLineComments, tokenize, tokenizeOverpass, tokenizeSparql
} from '../public/code-syntax.js';
import { examples } from '../public/query.js';
import { compileWorldQuery } from '../public/world-search.js';
import { churchClueExample } from '../public/query-plan.js';

const visible = tokens => tokens.filter(token => token.type !== 'space').map(token => [token.type, token.text]);
const typeOf = (tokens, text) => tokens.find(token => token.text === text)?.type;

// Runs an edit on a source written with | for the caret, or [ and ] around a selection.
function run(marked, operation, ...rest) {
  let source = marked;
  let start;
  let end;
  if (source.includes('|')) {
    start = end = source.indexOf('|');
    source = source.replace('|', '');
  } else {
    start = source.indexOf('[');
    source = source.replace('[', '');
    end = source.indexOf(']');
    source = source.replace(']', '');
  }
  const edit = operation(source, start, end, ...rest);
  const next = applyEdit(source, edit);
  const { selectionStart: a, selectionEnd: b } = edit;
  return a === b ? next.slice(0, a) + '|' + next.slice(a) : next.slice(0, a) + '[' + next.slice(a, b) + ']' + next.slice(b);
}

test('tokens cover the source exactly, in order', () => {
  const sources = [examples.cafes.query, examples.cycleways.query, '/* open', '"unterminated\nnode;', '{{', '£ ∑ 🗺️ node', ''];
  for (const source of sources) {
    for (const tokenizer of [tokenizeOverpass, tokenizeSparql]) {
      const tokens = tokenizer(source);
      assert.equal(tokens.map(token => token.text).join(''), source);
      let at = 0;
      for (const token of tokens) {
        assert.equal(token.start, at);
        assert.ok(token.text.length > 0);
        at += token.text.length;
      }
    }
  }
});

test('reads settings, statements, filters and output modifiers in Overpass QL', () => {
  const tokens = tokenizeOverpass('// Cafés\n[out:json][timeout:20][bbox:{{bbox}}];\nnwr["amenity"="cafe"](around:500,-33.9,18.4)->.a;\n.a out geom 10;');
  assert.deepEqual(visible(tokens), [
    ['comment', '// Cafés'],
    ['bracket', '['], ['setting', 'out'], ['operator', ':'], ['setting-value', 'json'], ['bracket', ']'],
    ['bracket', '['], ['setting', 'timeout'], ['operator', ':'], ['setting-value', '20'], ['bracket', ']'],
    ['bracket', '['], ['setting', 'bbox'], ['operator', ':'], ['macro', '{{bbox}}'], ['bracket', ']'], ['operator', ';'],
    ['keyword', 'nwr'], ['bracket', '['], ['string', '"amenity"'], ['operator', '='], ['string', '"cafe"'], ['bracket', ']'],
    ['bracket', '('], ['keyword', 'around'], ['operator', ':'], ['number', '500'], ['operator', ','],
    ['number', '-'], ['number', '33.9'], ['operator', ','], ['number', '18.4'], ['bracket', ')'],
    ['operator', '->'], ['set', '.a'], ['operator', ';'],
    ['set', '.a'], ['keyword', 'out'], ['modifier', 'geom'], ['number', '10'], ['operator', ';']
  ]);
});

test('reads a bracket as settings only before the first statement', () => {
  const tokens = tokenizeOverpass('[out:json];\nway[out:thing="x"];\nway[addr:street=Main];');
  assert.equal(tokens.filter(token => token.type === 'setting').length, 1);
  assert.equal(typeOf(tokens, 'out:thing'), 'ident');
  assert.equal(typeOf(tokens, 'addr:street'), 'ident');
  assert.equal(typeOf(tokens, 'Main'), 'ident');
  const dated = tokenizeOverpass('[date:"2020-01-01T00:00:00Z"][out:csv(::id, name; true)];');
  assert.equal(typeOf(dated, 'date'), 'setting');
  assert.equal(typeOf(dated, '"2020-01-01T00:00:00Z"'), 'string');
  assert.equal(typeOf(dated, 'csv'), 'setting-value');
  assert.equal(typeOf(dated, 'name'), 'setting-value');
});

test('keeps strings, comments and macros whole, including brackets and keywords inside them', () => {
  const tokens = tokenizeOverpass('node["name"="(out) \\"node\\""]; /* way [\n out */ // rel (\n{{center}} {{date:1 day}}');
  assert.deepEqual(visible(tokens).filter(([type]) => type !== 'bracket' && type !== 'operator'), [
    ['keyword', 'node'], ['string', '"name"'], ['string', '"(out) \\"node\\""'],
    ['comment', '/* way [\n out */'], ['comment', '// rel ('], ['macro', '{{center}}'], ['macro', '{{date:1 day}}']
  ]);
  assert.equal(tokenizeOverpass('"open string\nnode;')[0].text, '"open string');
  assert.equal(tokenizeOverpass('/* never closed\nnode;')[0].text, '/* never closed\nnode;');
  assert.equal(typeOf(tokenizeOverpass("way['highway'='path'];"), "'highway'"), 'string');
  assert.deepEqual(visible(tokenizeOverpass('{{ }} {{')), [['macro', '{{ }}'], ['bracket', '{'], ['bracket', '{']]);
});

test('a minus sign is part of a number only where a number can start', () => {
  assert.equal(typeOf(tokenizeOverpass('(-1.5,2)'), '-'), 'number');
  assert.equal(typeOf(tokenizeOverpass('(a - 1)'), '-'), 'operator');
  assert.equal(typeOf(tokenizeOverpass('(.a; - .b;)'), '-'), 'operator');
});

test('keyword matching is case-insensitive but not partial', () => {
  const tokens = tokenizeOverpass('NODE(1); nodes; out_x; way2;');
  assert.equal(typeOf(tokens, 'NODE'), 'keyword');
  assert.equal(typeOf(tokens, 'nodes'), 'ident');
  assert.equal(typeOf(tokens, 'out_x'), 'ident');
  assert.equal(typeOf(tokens, 'way2'), 'ident');
});

test('reads the SPARQL that Whole world search shows', () => {
  const sparql = compileWorldQuery(churchClueExample).query;
  const tokens = tokenizeSparql(sparql);
  assert.equal(tokens.map(token => token.text).join(''), sparql);
  const types = new Set(tokens.map(token => token.type));
  for (const type of ['keyword', 'variable', 'iri', 'prefixed', 'string', 'bracket']) assert.ok(types.has(type), type);
  assert.equal(typeOf(tokens, 'PREFIX'), 'keyword');
  assert.equal(typeOf(tokens, 'osm:'), 'prefixed');
  assert.equal(typeOf(tokens, '?osm'), 'variable');
  assert.ok(tokens.every(token => token.type !== 'text'), 'every character is understood');
  assert.deepEqual(bracketPairs(tokens).size > 0 && [...bracketPairs(tokens).values()].includes(-1), false);
});

test('tells SPARQL IRIs from comparisons, comments and prefixed names', () => {
  const tokens = tokenizeSparql('SELECT ?x WHERE { ?x a <https://a.b/c#d> ; osmkey:amenity "cafe"@en . FILTER(?d < 5 && ?e > 2) _:config qlss:algorithm qlss:libspatialjoin . } # done\nLIMIT 10');
  assert.equal(typeOf(tokens, '<https://a.b/c#d>'), 'iri');
  assert.equal(typeOf(tokens, 'a'), 'keyword');
  assert.equal(typeOf(tokens, '<'), 'operator');
  assert.equal(typeOf(tokens, 'osmkey:amenity'), 'prefixed');
  assert.equal(typeOf(tokens, '@en'), 'langtag');
  assert.equal(typeOf(tokens, 'FILTER'), 'keyword');
  assert.equal(typeOf(tokens, '_:config'), 'variable');
  assert.equal(typeOf(tokens, '# done'), 'comment');
  assert.equal(typeOf(tokens, 'LIMIT'), 'keyword');
  assert.equal(typeOf(tokenizeSparql('SELECT (COUNT(?x) AS ?n) WHERE {}'), 'COUNT'), 'function');
  assert.equal(typeOf(tokenizeSparql('"""multi\nline"""'), '"""multi\nline"""'), 'string');
  assert.equal(tokenize('node;', 'sparql')[0].type, 'ident');
  assert.equal(tokenize('node;', 'overpass')[0].type, 'keyword');
  assert.equal(tokenize('node;')[0].type, 'keyword');
});

test('pairs brackets and ignores those in strings and comments', () => {
  const source = '(node["a"="(["]({{bbox}}); // )\n);';
  const pairs = bracketPairs(tokenizeOverpass(source));
  assert.equal(pairs.get(0), source.lastIndexOf(')'));
  assert.equal(pairs.get(source.lastIndexOf(')')), 0);
  assert.equal(pairs.get(5), 14);
  assert.equal(pairs.has(source.indexOf('// )') + 3), false);
  assert.equal(pairs.has(source.indexOf('(["') + 1), false);
});

test('marks unmatched and mismatched brackets', () => {
  const pairs = bracketPairs(tokenizeOverpass('( ] [ )'));
  assert.equal(pairs.get(0), -1);
  assert.equal(pairs.get(2), -1);
  assert.equal(pairs.get(4), -1);
  assert.equal(pairs.get(6), -1);
  const nested = bracketPairs(tokenizeOverpass('{[()]}'));
  assert.deepEqual([...nested.entries()].sort((a, b) => a[0] - b[0]), [[0, 5], [1, 4], [2, 3], [3, 2], [4, 1], [5, 0]]);
});

test('matches the bracket before the caret first, then the one after', () => {
  const pairs = bracketPairs(tokenizeOverpass('a(b)(c'));
  assert.deepEqual(matchBracket(pairs, 2), { open: 1, close: 3, matched: true });
  assert.deepEqual(matchBracket(pairs, 4), { open: 1, close: 3, matched: true });
  assert.deepEqual(matchBracket(pairs, 1), { open: 1, close: 3, matched: true });
  assert.deepEqual(matchBracket(pairs, 5), { open: 4, close: -1, matched: false });
  assert.equal(matchBracket(pairs, 0), null);
  assert.equal(matchBracket(new Map(), 3), null);
});

test('finds lines and columns', () => {
  const source = 'ab\n\ncd\n';
  const starts = lineStarts(source);
  assert.deepEqual(starts, [0, 3, 4, 7]);
  assert.deepEqual([0, 2, 3, 4, 6, 7].map(offset => lineOf(starts, offset)), [0, 0, 1, 2, 2, 3]);
  assert.deepEqual(position(source, 5), { line: 2, column: 1 });
  assert.deepEqual(lineStarts(''), [0]);
});

test('Tab inserts two spaces, or indents every selected line', () => {
  assert.equal(run('node|;', tabEdit), 'node  |;');
  assert.equal(run('no[de];', tabEdit), 'no  |;');
  assert.equal(run('[a\nb]\n\nc', tabEdit), '[  a\n  b]\n\nc');
  assert.equal(run('a[\n\nb]', tabEdit), '  a[\n\n  b]');
  assert.equal(run('a\n[b\n]c', tabEdit), 'a\n[  b\n]c');
  assert.equal(run('|a', indentLines), '  |a');
});

test('Shift+Tab outdents by up to two spaces or one tab', () => {
  assert.equal(run('    a|', tabEdit, true), '  a|');
  assert.equal(run(' |a', tabEdit, true), '|a');
  assert.equal(run('[  a\n\tb\nc]', outdentLines), '[a\nb\nc]');
  assert.equal(run('a|', outdentLines), 'a|');
  assert.equal(run('  [a]b', outdentLines), '[a]b');
});

test('toggles line comments at the shallowest indent', () => {
  assert.equal(run('node|;', toggleLineComments), '// node|;');
  assert.equal(run('// node|;', toggleLineComments), 'node|;');
  assert.equal(run('//node|;', toggleLineComments), 'node|;');
  assert.equal(run('[  a\n\n    b]', toggleLineComments), '[  // a\n\n  //   b]');
  assert.equal(run('[  // a\n\n  //   b]', toggleLineComments), '[  a\n\n    b]');
  // A mix of commented and plain lines comments all of them.
  assert.equal(run('[// a\nb]', toggleLineComments), '[// // a\n// b]');
  // The line under a selection that ends at its very start is left alone.
  assert.equal(run('[a\n]b', toggleLineComments), '[// a\n]b');
  assert.equal(run('|', toggleLineComments), '// |');
  assert.equal(run('x\n  |\ny', toggleLineComments), 'x\n  // |\ny');
  assert.equal(run('?x a ?y|', toggleLineComments, commentMarker('sparql')), '# ?x a ?y|');
  assert.equal(run('# ?x|', toggleLineComments, '#'), '?x|');
  assert.equal(commentMarker('overpass'), '//');
});

test('a caret inside a removed comment marker lands where the marker was', () => {
  assert.equal(run('/|/ a', toggleLineComments), '|a');
  assert.equal(run('  //| a', toggleLineComments), '  |a');
});

test('Enter keeps the indent and opens a level after a bracket', () => {
  assert.equal(run('  node;|', newlineEdit), '  node;\n  |');
  assert.equal(run('(|', newlineEdit), '(\n  |');
  assert.equal(run('  (|)', newlineEdit), '  (\n    |\n  )');
  assert.equal(run('  {  |  }', newlineEdit), '  {  \n    |\n  }');
  assert.equal(run('a[bc]d', newlineEdit), 'a\n|d');
  assert.equal(run('\t\tx|', newlineEdit), '\t\tx\n\t\t|');
});

test('shrinks an edit to the part that changes', () => {
  const source = 'abc\ndef';
  assert.deepEqual(shrinkEdit(source, { start: 0, end: 7, text: 'abc\nXdef', selectionStart: 1, selectionEnd: 1 }),
    { start: 4, end: 4, text: 'X', selectionStart: 1, selectionEnd: 1 });
  assert.deepEqual(shrinkEdit(source, { start: 0, end: 7, text: 'abc\ndef' }), { start: 7, end: 7, text: '' });
  assert.deepEqual(shrinkEdit('aaa', { start: 0, end: 3, text: 'aa' }), { start: 2, end: 3, text: '' });
  const edit = toggleLineComments('a\nb\nc', 2, 2);
  const small = shrinkEdit('a\nb\nc', edit);
  assert.equal(applyEdit('a\nb\nc', small), applyEdit('a\nb\nc', edit));
  assert.deepEqual([small.start, small.end, small.text], [2, 2, '// ']);
});

test('finds the line an Overpass error points at', () => {
  const source = '[out:json];\nnode[amenity=cafe]\nout;';
  assert.equal(overpassErrorLine('Overpass rejected the query. line 2: parse error: \';\' expected - \'out\' found.', source), 2);
  assert.equal(overpassErrorLine('Error: line 3: static error: Unknown type "nod"', source), 3);
  // The app trims the query before sending it, so leading blank lines move the count.
  assert.equal(overpassErrorLine('line 1: parse error: x', '\n\n  node;'), 3);
  // Lines past the editor's text come from blocks the app appends.
  assert.equal(overpassErrorLine('line 9: parse error: x', source), null);
  assert.equal(overpassErrorLine('line 0: parse error: x', source), null);
  assert.equal(overpassErrorLine('Overpass did not complete the query.', source), null);
  assert.equal(overpassErrorLine('Tried 3: line 5 servers', source), null);
  assert.equal(overpassErrorLine(undefined, source), null);
});

test('tokenizes a 2,000-line query quickly and losslessly', () => {
  const block = '// Shops near water\nnwr["shop"~"^(bakery|butcher)$"]({{bbox}})->.shops;\nway(around.shops:250)["natural"="water"];\nout geom;\n';
  const source = '[out:json][timeout:60];\n' + block.repeat(500);
  const started = performance.now();
  const tokens = tokenizeOverpass(source);
  const pairs = bracketPairs(tokens);
  const elapsed = performance.now() - started;
  assert.equal(lineStarts(source).length, 2002);
  assert.equal(tokens.map(token => token.text).join('').length, source.length);
  assert.ok([...pairs.values()].every(partner => partner >= 0));
  assert.ok(elapsed < 500, `took ${elapsed} ms`);
});
