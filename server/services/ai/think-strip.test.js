const test = require('node:test');
const assert = require('node:assert/strict');
const { stripThinking } = require('./think-strip');

test('removes a leading think block and the whitespace after it', () => {
  assert.equal(stripThinking('<think>\nplan the answer\n</think>\n\nHello there.'), 'Hello there.');
});

test('removes <thinking> blocks too, case-insensitively', () => {
  assert.equal(stripThinking('<Thinking>hmm</THINKING>Answer'), 'Answer');
});

test('removes several blocks, including ones in the middle, and keeps the text around them', () => {
  assert.equal(stripThinking('A <think>x</think>B<thinking>y\nz</thinking> C'), 'A B C');
});

test('an unclosed opening tag at the start means the whole output was reasoning', () => {
  assert.equal(stripThinking('<think>I was still thinking when the tokens ran out'), '');
  assert.equal(stripThinking('  \n<thinking>never closed'), '');
});

test('an unclosed tag that is not at the start is left alone', () => {
  const text = 'Use the <think> tag to mark reasoning.';
  assert.equal(stripThinking(text), text);
});

test('a stray closing tag is not treated as a block boundary', () => {
  const text = 'Answer first </think> then more';
  assert.equal(stripThinking(text), text);
});

test('text without tags is returned unchanged, whitespace included', () => {
  assert.equal(stripThinking('  plain answer \n'), '  plain answer \n');
});

test('non-strings pass through', () => {
  assert.equal(stripThinking(undefined), undefined);
  assert.equal(stripThinking(null), null);
});

test('similar tag names are not stripped', () => {
  const text = '<thinker>keep</thinker> <thinkpad>keep</thinkpad>';
  assert.equal(stripThinking(text), text);
});

test('a block is matched lazily to its own closing tag', () => {
  assert.equal(stripThinking('<think>a</think>kept<think>b</think>'), 'kept');
});

test('splitThinking returns the removed reasoning beside the answer', () => {
  const { splitThinking } = require('./think-strip');
  assert.deepEqual(splitThinking('<think>\nplan\n</think>\n\nHello.'), { content: 'Hello.', reasoning: 'plan' });
  assert.deepEqual(splitThinking('A <think>x</think>B<thinking>y</thinking> C'), { content: 'A B C', reasoning: 'x\n\ny' });
  assert.deepEqual(splitThinking('<think>ran out of tokens'), { content: '', reasoning: 'ran out of tokens' });
  assert.deepEqual(splitThinking('No reasoning here.'), { content: 'No reasoning here.', reasoning: '' });
  assert.deepEqual(splitThinking(undefined), { content: undefined, reasoning: '' });
});
