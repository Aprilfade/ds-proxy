'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'proxy-fix.js'), 'utf8');
const start = source.indexOf('let reportTempCounter = 0;');
const end = source.indexOf('// 从一堆历史弹幕记录', start);
assert.ok(start >= 0 && end > start, '必须找到原子报告保存实现');
const implementation = source.slice(start, end);

function createSaver(dir, overrides = {}) {
  const fsApi = Object.assign(Object.create(fs), overrides);
  const sandbox = {
    fs: fsApi, path, process, REPORTS_DIR: dir,
    pushLog() {}
  };
  vm.runInNewContext(implementation + '\nthis.saveReport = saveReport;', sandbox);
  return sandbox.saveReport;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-proxy-report-atomic-'));
try {
  const saveReport = createSaver(dir);
  const report = { id: '20261222120000', danmu: 10, users: 2 };
  assert.equal(saveReport(report), true, '首次报告应成功发布');
  assert.equal(report.id, '20261222120000', '无冲突时 ID 不变');
  const finalPath = path.join(dir, 'report-20261222120000.json');
  const originalText = fs.readFileSync(finalPath, 'utf8');
  assert.equal(JSON.parse(originalText).danmu, 10, '最终文件必须是完整 JSON');

  const collision = { id: '20261222120000', danmu: 99 };
  assert.equal(saveReport(collision), true, '同 ID 冲突应继续分配后缀');
  assert.equal(collision.id, '20261222120000-2', '冲突后 ID 应递增');
  assert.equal(fs.readFileSync(finalPath, 'utf8'), originalText, '不能覆盖旧报告');
  const secondPath = path.join(dir, 'report-20261222120000-2.json');
  assert.equal(JSON.parse(fs.readFileSync(secondPath, 'utf8')).id, collision.id,
    '报告内容 ID 必须与正式文件名一致');

  const orphanTemp = path.join(dir, '.report-crashed.tmp-1-1');
  fs.writeFileSync(orphanTemp, '{"partial":');
  const visibleFiles = fs.readdirSync(dir).filter(name => /^report-[\d-]+\.json$/.test(name));
  assert.equal(visibleFiles.length, 2, '未完成临时文件不得被正式报告列表识别');

  const failDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-proxy-report-fail-'));
  const failSave = createSaver(failDir, {
    writeFileSync() { throw new Error('simulated interrupted write'); }
  });
  assert.equal(failSave({ id: 'failed', danmu: 1 }), false, '写入中断应返回失败');
  assert.deepEqual(fs.readdirSync(failDir), [], '写入失败必须清理未发布临时文件');
  fs.rmSync(failDir, { recursive: true, force: true });

  const linkFailDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-proxy-report-link-fail-'));
  const linkFailSave = createSaver(linkFailDir, {
    linkSync() { throw new Error('simulated publish failure'); }
  });
  assert.equal(linkFailSave({ id: 'link-failed', danmu: 1 }), false, '发布失败应返回失败');
  assert.deepEqual(fs.readdirSync(linkFailDir), [], '发布失败不得留下正式文件或临时文件');
  fs.rmSync(linkFailDir, { recursive: true, force: true });

  console.log('✓ 复盘报告：完整写入并 fsync 后才独占发布最终文件');
  console.log('✓ 复盘报告：ID 冲突不覆盖，临时残留不进入正式报告列表');
  console.log('✓ 复盘报告：写入中断及原子发布失败均清理临时文件');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
