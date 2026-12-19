#!/usr/bin/env node
'use strict';

// 从 res.send(`...`) 页面模板中提取脚本，只编译、不执行。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sourcePath = path.resolve(__dirname, '..', 'proxy-fix.js');
const source = fs.readFileSync(sourcePath, 'utf8');

function skipTemplate(text, start) {
  // 外层模板中的内层反引号必须转义，因此第一个未转义反引号就是结束符。
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
    } else if (text[i] === '`') {
      return i + 1;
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

function extractMobileSnippet(text) {
  const declaration = "const MOBILE_SNIPPET =";
  const start = text.indexOf(declaration);
  if (start === -1) return null;
  const expressionStart = start + declaration.length;
  const tail = text.slice(expressionStart);
  const end = /;\s*app\.use\(\(req, res, next\) =>/.exec(tail);
  if (!end) throw new Error("无法定位 MOBILE_SNIPPET 结束位置");
  const expression = tail.slice(0, end.index);
  return new vm.Script(expression, { filename: "proxy-fix.js:MOBILE_SNIPPET" }).runInNewContext({});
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
const mobileSnippet = extractMobileSnippet(source);
if (mobileSnippet) pages.push({ content: mobileSnippet, label: "proxy-fix.js:MOBILE_SNIPPET" });
const wordsPath = path.resolve(__dirname, "..", "words.html");
pages.push({ content: fs.readFileSync(wordsPath, "utf8"), label: "words.html" });

for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
  const scripts = extractScripts(pages[pageIndex].content);
  if (scripts.length === 0) continue;
  pageCount++;
  for (let scriptIndex = 0; scriptIndex < scripts.length; scriptIndex++) {
    const script = scripts[scriptIndex];
    const filename = `${pages[pageIndex].label || `proxy-fix.js:res.send#${pageIndex + 1}`}:script#${scriptIndex + 1}`;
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
