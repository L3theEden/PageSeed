import { parseArgs } from 'node:util';
import { loadEnvironment } from './core/environment.ts';
import { run } from './core/run.ts';
import { systems } from './systems/registry.ts';

const usage = `npm run ps -- <validate|fill|seed> --module <模块> --data <xlsx> --case <case_id>
  --system <系统>（默认 demo）
  --env <环境>（默认 local）
  --config <配置>（默认 config/environments.json）`;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      system: { type: 'string', default: 'demo' },
      env: { type: 'string', default: 'local' },
      config: { type: 'string', default: 'config/environments.json' },
      module: { type: 'string' },
      data: { type: 'string' },
      case: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const mode = positionals[0];
  if (values.help || !process.argv.slice(2).length) {
    console.log(usage);
  } else {
    if (positionals.length !== 1 || (mode !== 'validate' && mode !== 'fill' && mode !== 'seed') ||
        !values.module || !values.data || !values.case) {
      throw new Error(`运行参数不完整。\n${usage}`);
    }
    const module = systems.get(values.system)?.get(values.module);
    if (!module) throw new Error(`未注册的系统或模块 ${values.system}/${values.module}`);
    process.exitCode = await run({
      mode, system: values.system, environmentName: values.env,
      environment: await loadEnvironment(values.config, values.system, values.env),
      module, dataFile: values.data, caseId: values.case,
    });
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
