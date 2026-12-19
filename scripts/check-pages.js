#!/usr/bin/env node
'use strict';

// 从 res.send(`...`) 页面模板中提取脚本，只编译、不执行。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sourcePath = path.resolve(__dirname, '..', 'proxy-fix.js');
const source = fs.readFileSync(sourcePath, 'utf8');

function skipQuoted(text, index, quote) {
  for (let i = index + 1; i < text.length; i++) {
    if (text[i] === '\\\\') {
      i++;
    } else if (text[i] === quote) {
      return i + 1;
    }
  }
  throw new Error('未闭合的字符串');
}

function skipTemplateExpression(text, index) {
  let depth = 1;
  for (let i = index; i < text.length; i++) {
    const char = text[i];
    if (char === '\\\\') {
      i++;
    } else if (char === "'" || char === '"') {
      i = skipQuoted(text, i, char) - 1;
    } else if (char === '`') {
      i = skipTemplate(text, i) - 1;
    } else if (char === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i + 2);
      i = end === -1 ? text.length : end;
    } else if (char === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) throw new Error('未闭合的块注释');
      i = end + 1;
    } else if (char === '{') {
      depth++;
    } else if (char === '}' && --depth === 0) {
      return i + 1;
    }
  }
  throw new Error('未闭合的模板表达式');
}

function skipTemplate(text, start) {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '\\\\') {
      i++;
    } else if (text[i] === '`') {
      return i + 1;
    } else if (text[i] === '$' && text[i + 1] === '{') {
      i = skipTemplateExpression(text, i + 2) - 1;
    }
  }
  throw new Error('未闭合的模板字符串');
}

function findPageTemplates(text) {
  const pages = [];
  const callPattern = /\bres\.send\s*\(\s*`/g;
  let match;

  while ((match = callPattern.exec(text))) {
    const templateStart = callPattern.lastIndex - 1;
    const templateEnd = skipTemplate(text, templateStart);
    pages.push({
      start: templateStart,
      content: text.slice(templateStart + 1, templateEnd - 1)
    });
    callPattern.lastIndex = templateEnd;
  }
  return pages;
}

function extractScripts(html) {
  const scripts = [];
  const pattern = /<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi;
  let match;
  while ((match = pattern.exec(html))) {
    // 外层页面模板为输出 HTML 转义的反引号和 ${...} 还原为页面脚本原文。
    const code = match[1]
      .replace(/\\`/g, '`')
      .replace(/\\\$\{/g, '${');
    scripts.push({ code, offset: match.index });
  }
  return scripts;
}

let pageCount = 0;
let scriptCount = 0;
const pages = findPageTemplates(source);

for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
  const scripts = extractScripts(pages[pageIndex].content);
  if (scripts.length === 0) continue;
  pageCount++;
  for (let scriptIndex = 0; scriptIndex < scripts.length; scriptIndex++) {
    const script = scripts[scriptIndex];
    const filename = `proxy-fix.js:res.send#${pageIndex + 1}:script#${scriptIndex + 1}`;
    try {
      new vm.Script(script.code, { filename });
      scriptCount++;
    } catch (error) {
      console.error(`✗ ${filename}: ${error.message}`);
      process.exitCode = 1;
    }
  }
}

if (pageCount === 0 || scriptCount === 0) {
  console.error('未找到可检查的 res.send 页面脚本，请确认页面模板提取规则。');
  process.exitCode = 1;
} else if (!process.exitCode) {
  console.log(`✓ 已检查 ${pageCount} 个页面模板中的 ${scriptCount} 段内嵌脚本。`);
}
