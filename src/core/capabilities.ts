import type { PageModule } from './module.ts';
import { detailSchemas, fieldSpec } from './workbook.ts';

/** Registry declarations only. A read method alone cannot establish read-only behaviour or successful recovery. */
export function describeModule(module: PageModule) {
  const { schema, dataFile } = module;
  const details = detailSchemas(schema);
  const sensitive = [schema, ...details].some(group => Object.values(group.fields).some(definition => {
    const spec = fieldSpec(definition);
    return spec.sensitive || spec.kind === 'file';
  }));
  return {
    id: schema.moduleId, dataFile, seed: typeof module.seed === 'function', templateVersion: schema.version,
    capabilities: {
      details: details.map(detail => detail.key),
      urlPatterns: Boolean(module.urlPatterns?.length), urlQuery: Boolean(Object.keys(module.urlQuery ?? {}).length),
      fill: typeof module.fill === 'function', readValues: typeof module.readValues === 'function',
      readIdentity: typeof module.readIdentity === 'function', fieldLocator: typeof module.fieldLocator === 'function',
      sensitive, contextFields: Boolean(module.contextFields?.length || Object.keys(module.detailContextFields ?? {}).length),
      fillEffects: Boolean(Object.keys(module.fillEffects ?? {}).length), prepareSeed: typeof module.prepareSeed === 'function',
    },
  };
}
