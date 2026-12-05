import {test,expect} from 'bun:test';
import {readFileSync} from 'node:fs';
const manifest=JSON.parse(readFileSync(new URL('./voiceos.integration.json',import.meta.url),'utf8'));
test('all ten action descriptions meet the 100-character CI limit',()=>{expect(manifest.tools).toHaveLength(10);for(const tool of manifest.tools){expect(typeof tool.description).toBe('string');expect(tool.description.trim().length).toBeGreaterThan(0);expect(tool.description.length).toBeLessThanOrEqual(100);expect(tool.description).toContain('Use when');}});
