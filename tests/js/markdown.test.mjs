import test from 'node:test';
import assert from 'node:assert/strict';

import {
  escapeHtml,
  isSafeLinkUrl,
  renderMarkdown,
} from '../../src/shared/markdown.js';

test('escapeHtml escapes all HTML metacharacters', () => {
  assert.equal(escapeHtml('<a href="x" title=\'y\'>&</a>'), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml(42), '42');
});

test('isSafeLinkUrl allows only absolute http(s), mailto and clean values', () => {
  assert.equal(isSafeLinkUrl('https://example.com/path?q=1'), true);
  assert.equal(isSafeLinkUrl('http://localhost:8080'), true);
  assert.equal(isSafeLinkUrl('mailto:user@example.com'), true);
  assert.equal(isSafeLinkUrl('HTTPS://EXAMPLE.COM'), true);
  assert.equal(isSafeLinkUrl('javascript:alert(1)'), false);
  assert.equal(isSafeLinkUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeLinkUrl('vbscript:msgbox(1)'), false);
  assert.equal(isSafeLinkUrl('/relative/path'), false);
  assert.equal(isSafeLinkUrl(''), false);
  assert.equal(isSafeLinkUrl('   '), false);
  assert.equal(isSafeLinkUrl('https://example.com/\nnext'), false);
  assert.equal(isSafeLinkUrl('https://example.com/\u0000x'), false);
  assert.equal(isSafeLinkUrl(null), false);
});

test('renderMarkdown returns empty output for empty or whitespace input', () => {
  assert.equal(renderMarkdown(''), '');
  assert.equal(renderMarkdown('   \n\t\n'), '');
  assert.equal(renderMarkdown(null), '');
  assert.equal(renderMarkdown(undefined), '');
});

test('renderMarkdown escapes raw HTML instead of passing it through', () => {
  const html = renderMarkdown('<script>alert("x")</script>\n\n<img src=x onerror=alert(1)>');
  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('renderMarkdown renders safe markdown links with safe rel attributes', () => {
  const html = renderMarkdown('See [the docs](https://example.com/docs?a=1&b=2) or [mail](mailto:hi@example.com).');
  assert.ok(html.includes('<a href="https://example.com/docs?a=1&amp;b=2" target="_blank" rel="noopener noreferrer nofollow">the docs</a>'));
  assert.ok(html.includes('<a href="mailto:hi@example.com"'));
  assert.ok(!html.includes('&amp;amp;'));
});

test('renderMarkdown drops unsafe link targets but keeps the label', () => {
  const html = renderMarkdown('[click](javascript:alert(1)) and [data](data:text/html,evil)');
  assert.ok(!html.includes('<a '));
  assert.ok(!html.includes('javascript:'));
  assert.ok(html.includes('click'));
  assert.ok(html.includes('data'));
});

test('renderMarkdown escapes quotes in link href attributes', () => {
  const html = renderMarkdown('[x](https://example.com/"onmouseover="alert)');
  assert.ok(html.includes('<a href="https://example.com/'));
  assert.ok(html.includes('onmouseover'));
  assert.ok(!html.includes('" onmouseover="'));
  const href = /<a href="([^"]*)"/.exec(html)?.[1] || '';
  assert.ok(href.endsWith('alert'));
  assert.ok(!href.includes('onmouseover="'));
});

test('renderMarkdown renders headings with matching levels', () => {
  const html = renderMarkdown('# Title\n\n### Sub ###\n\n###### Deep');
  assert.ok(html.includes('<h1>Title</h1>'));
  assert.ok(html.includes('<h3>Sub</h3>'));
  assert.ok(html.includes('<h6>Deep</h6>'));
  assert.ok(!html.includes('<h1>Title</h1>'.replace('Title', 'Title ###')));
});

test('renderMarkdown renders paragraphs with line breaks', () => {
  const html = renderMarkdown('first line\nsecond line\n\nnext paragraph');
  assert.equal(html, '<p>first line<br>second line</p>\n<p>next paragraph</p>');
});

test('renderMarkdown renders unordered and ordered lists', () => {
  assert.equal(renderMarkdown('- one\n- two'), '<ul><li>one</li><li>two</li></ul>');
  assert.equal(renderMarkdown('* a\n* b'), '<ul><li>a</li><li>b</li></ul>');
  assert.equal(renderMarkdown('1. first\n2. second'), '<ol><li>first</li><li>second</li></ol>');
});

test('renderMarkdown renders blockquotes and horizontal rules', () => {
  assert.equal(renderMarkdown('> quoted\n> line'), '<blockquote><p>quoted<br>line</p></blockquote>');
  assert.equal(renderMarkdown('---'), '<hr>');
  assert.equal(renderMarkdown('* * *'), '<hr>');
  assert.equal(renderMarkdown('___'), '<hr>');
});

test('renderMarkdown renders fenced code blocks with language class and escapes code', () => {
  const html = renderMarkdown('```js\nconst x = "<tag>";\n```');
  assert.ok(html.includes('<pre class="md-code"><code class="language-js">const x = &quot;&lt;tag&gt;&quot;;</code></pre>'));
  const plain = renderMarkdown('```\nplain & simple\n```');
  assert.ok(plain.includes('<code>plain &amp; simple</code>'));
});

test('renderMarkdown sanitizes the code fence language token', () => {
  const html = renderMarkdown('```js" onclick="evil\nx\n```');
  assert.ok(!html.includes('onclick='));
  assert.ok(html.includes('class="language-js"') || html.includes('<pre class="md-code"><code>'));
});

test('renderMarkdown renders inline code without interpreting markdown inside it', () => {
  const html = renderMarkdown('Use `**not bold**` and `<b>` here');
  assert.ok(html.includes('<code>**not bold**</code>'));
  assert.ok(html.includes('<code>&lt;b&gt;</code>'));
  assert.ok(!html.includes('<strong>not bold</strong>'));
});

test('renderMarkdown renders bold, italic, strikethrough and word-boundary underscores', () => {
  assert.ok(renderMarkdown('**bold** and __also bold__').includes('<strong>bold</strong> and <strong>also bold</strong>'));
  assert.ok(renderMarkdown('*italic* text').includes('<em>italic</em>'));
  assert.ok(renderMarkdown('_italic_ text').includes('<em>italic</em>'));
  assert.ok(renderMarkdown('~~gone~~').includes('<del>gone</del>'));

  const snake = renderMarkdown('call snake_case_name and my_var_2 now');
  assert.ok(snake.includes('snake_case_name'));
  assert.ok(!snake.includes('<em>'));
  assert.ok(snake.includes('my_var_2'));
});

test('renderMarkdown combines inline formatting and links', () => {
  const html = renderMarkdown('**Bold** with [a link](https://example.com) and `code`');
  assert.ok(html.includes('<strong>Bold</strong>'));
  assert.ok(html.includes('<a href="https://example.com"'));
  assert.ok(html.includes('<code>code</code>'));
});

test('renderMarkdown normalizes CRLF newlines', () => {
  const html = renderMarkdown('# Title\r\n\r\nParagraph\r\nline 2');
  assert.equal(html, '<h1>Title</h1>\n<p>Paragraph<br>line 2</p>');
});

test('renderMarkdown handles text that looks like a block marker without looping', () => {
  const html = renderMarkdown('   #\nplain');
  assert.ok(html.includes('plain'));
  assert.ok(html.length > 0);
});
