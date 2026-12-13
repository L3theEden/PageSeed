import { describeModule } from '../../src/core/capabilities.ts';
import { systems, scenarios } from '../../src/systems/registry.ts';

// Add a test reference only after observing its assertions. Methods alone never count as behaviour.
const observations: Record<string, { flow: string; capture?: string; resume?: string; sensitive?: string }> = {
  profile: { flow: 'request-flow', capture: 'capture', resume: 'v11-ux' },
  delivery: { flow: 'request-flow' },
  order: { flow: 'order', capture: 'capture', resume: 'browser-attach', sensitive: 'run-redaction' },
  'filing-create': { flow: 'filing-flow' },
  'filing-admin': { flow: 'filing-flow' },
  'filing-section-a': { flow: 'filing-flow', capture: 'filing-flow', resume: 'filing-flow', sensitive: 'filing-flow' },
  'filing-section-b': { flow: 'filing-flow' },
};

export function renderMatrix() {
  const demo = [...systems.get('demo')!.values()].map(describeModule);
  const tested = (entry: string | undefined, declared: boolean) =>
    !declared ? '不适用' : entry ? '[本地已测](../../../tests/' + entry + '.spec.ts)' : '已声明，未验证';
  return [
    '# 内置模块能力与本地验证', '',
    '在仓库根目录运行 `node tests/support/module-matrix.ts` 可重新生成本页。脚本只列出 demo 的显式注册，日常用 `npm run ps -- list --system demo --json` 查看本机声明。', '',
    '## 注册与模板', '',
    '| 模块 | 版本 | 默认工作簿 | 明细 | 路径选路 | 参数约束 | 联动声明 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...demo.map(({ id, dataFile, templateVersion, capabilities: c }) => '| ' + [id, templateVersion,
      dataFile ? '[' + dataFile + '](../../../' + dataFile + ')' : '显式 --data', c.details.join('、') || '不适用',
      tested('capabilities', c.urlPatterns), c.urlQuery ? '已声明' : '不适用', c.fillEffects ? '已声明' : '不适用'].join(' | ') + ' |'),
    '', '已注册场景为 ' + [...scenarios.get('demo')!.keys()].join('、') + '。模板版本、启用用例、逐条校验与选路由 [契约回归](../../../tests/capabilities.spec.ts) 核对。', '',
    '## 行为证据', '',
    '| 模块 | 填写 | 实值读回 | 采值 | 敏感保护 | 局部续填 | Seed 创建读回 | 创建前恢复 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...demo.map(({ id, seed, capabilities: c }) => {
      const evidence = observations[id];
      return '| ' + [id, tested(evidence?.flow, c.fill), tested(evidence?.flow, c.readValues),
        tested(evidence?.capture, c.readValues), tested(evidence?.sensitive, c.sensitive),
        tested(evidence?.resume, c.readValues), tested(evidence?.flow, seed), tested(undefined, seed && c.prepareSeed)].join(' | ') + ' |';
    }),
    '', '“已声明”表示契约具备前提，例如采值和补空需要 readValues。“本地已测”链接到合成数据的断言。“不适用”表示该模块未启用该能力或没有相应字段。“未验证”表示缺少这项行为的独立证据。', '',
    '局部续填覆盖按条件补空或中断续填，具体断言见对应测试。授权身份、只读副作用及生产环境必须由接入方另行确认。', '',
    '内置 Seed 仍按旧契约读回创建事实，未声明 outcome.verified。创建前恢复与独立验收由 [本地可恢复适配](../../../tests/support/recoverable-profile.ts) 和 [故障注入](../../../tests/recovery-flow.spec.ts) 验证，仅在测试中启用。', '',
  ].join('\n');
}

if (import.meta.main) process.stdout.write(renderMatrix());
