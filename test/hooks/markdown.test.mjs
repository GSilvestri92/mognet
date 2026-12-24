import assert from 'node:assert/strict';
import test from 'node:test';
import { toAnsi } from '../../src/hooks/markdown.mjs';

// Styles as readable tags.
const TAGS = { 0: '/', 1: 'b', 2: 'dim', 3: 'i', 36: 'code' };
const shown = (text) => toAnsi(text).replace(/\x1b\[(\d+)m/g, (_, n) => `<${TAGS[n]}>`);

test('headings, emphasis, code, links, lists, quotes and rules are styled', () => {
  assert.equal(shown('## Title with `x` in it'), '<b>Title with <code>x</><b> in it</>');
  assert.equal(shown('a **bold _it_ word** and *it*'), 'a <b>bold <i>it</><b> word</> and <i>it</>');
  assert.equal(shown('- one\n  * two\n1. three'), '• one\n  • two\n1. three');
  assert.equal(shown('[site](https://x.y/z) [https://x.y](https://x.y)'), 'site (https://x.y/z) https://x.y');
  assert.equal(shown('> said\n\n---'), `<dim>│</> said\n\n<dim>${'─'.repeat(20)}</>`);
});

test('code and names keep their own symbols', () => {
  assert.equal(shown('snake_case_name, 2 * 3 * 4, `**x**`'), 'snake_case_name, 2 * 3 * 4, <code>**x**</>');
  assert.equal(shown('```js\n# no **title**\n| a | b |\n\n```\nafter'), '  <code># no **title**</>\n  <code>| a | b |</>\n\nafter');
  assert.equal(shown('```\nnever closed'), '  <code>never closed</>');
});

test('tables are aligned, and a wide one becomes a list', () => {
  assert.equal(shown('| V | Name |\n|---|:--|\n| **v26** | Lithium |\n| v8 |'), '<b>V</>   │ <b>Name</>\n────┼────────\n<b>v26</> │ Lithium\nv8  │');
  assert.equal(shown(`| A | B |\n|--|--|\n| x | ${'y'.repeat(100)} |`), `• <b>A</>: x\n  <b>B</>: ${'y'.repeat(100)}`);
});

test('escape sequences and control characters of the answer are removed', () => {
  assert.equal(toAnsi('a\x1b[2J\x1b]0;title\x07b\x1b[31mc\x07\x9b\r\nd\te'), 'abc\nd\te');
});
