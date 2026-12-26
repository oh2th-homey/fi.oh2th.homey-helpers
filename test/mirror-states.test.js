'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { checkCapabilities, mirrorStates, setValue } = require('..');

const HEATING = 'onoff.enum_state_heating';
const IN_USE = 'onoff.enum_state_in_use';

function fakeDevice(caps, language = 'en') {
  const values = { ...caps };
  const options = {};
  return {
    values,
    options,
    homey: {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      i18n: { getLanguage: () => language },
      manifest: {
        capabilities: {
          enum_state: {
            type: 'enum',
            values: [
              { id: 'off', title: { en: 'Off' } },
              { id: 'heating', title: { en: 'Heating', nl: 'Verwarmen' } },
              { id: 'in_use', title: { en: 'In use' } }
            ]
          },
          enum_level: { type: 'enum', values: [{ id: 'heating', title: { en: 'Heating' } }] }
        }
      }
    },
    driver: { manifest: { capabilities: Object.keys(caps) } },
    log: () => {},
    error: (error) => assert.fail(error),
    getName: () => 'test',
    hasCapability: (k) => k in values,
    getCapabilities: () => Object.keys(values),
    getCapabilityValue: (k) => values[k],
    setCapabilityValue: async (k, v) => {
      values[k] = v;
    },
    setCapabilityOptions: async (k, v) => {
      options[k] = v;
    },
    addCapability: async (k) => {
      values[k] = null;
    },
    removeCapability: async (k) => {
      delete values[k];
    }
  };
}

test('mirrorStates adds the mirrors, hidden, and sets them from the current value', async () => {
  const ctx = fakeDevice({ onoff: true, enum_state: 'heating' });
  const result = await mirrorStates(ctx, { enum_state: ['heating', 'in_use'] }, 0);
  assert.deepStrictEqual(result, { added: [HEATING, IN_USE], removed: [] });
  assert.deepStrictEqual(ctx.values, { onoff: true, enum_state: 'heating', [HEATING]: true, [IN_USE]: false });
  assert.deepStrictEqual(ctx.options[IN_USE], {
    title: 'In use',
    insightsTitleTrue: 'In use - on',
    insightsTitleFalse: 'In use - off',
    setable: false,
    uiComponent: null,
    uiQuickAction: false
  });
});

test('mirrorStates uses the Homey language, else English', async () => {
  const ctx = fakeDevice({ enum_state: null }, 'nl');
  await mirrorStates(ctx, { enum_state: ['heating', 'in_use'] }, 0);
  assert.strictEqual(ctx.options[HEATING].title, 'Verwarmen');
  assert.strictEqual(ctx.options[IN_USE].title, 'In use');
  assert.strictEqual(ctx.values[HEATING], null);
});

test('mirrorStates removes mirrors no longer in the map and nothing else', async () => {
  const ctx = fakeDevice({ enum_state: 'off', [HEATING]: false, [IN_USE]: false, 'onoff.pump': true });
  assert.deepStrictEqual(await mirrorStates(ctx, { enum_state: ['heating'] }, 0), { added: [], removed: [IN_USE] });
  assert.deepStrictEqual(await mirrorStates(ctx, {}, 0), { added: [], removed: [HEATING] });
  assert.deepStrictEqual(ctx.values, { enum_state: 'off', 'onoff.pump': true });
});

test('mirrorStates skips an enum the device does not have', async () => {
  const ctx = fakeDevice({ enum_state: 'off' });
  await mirrorStates(ctx, { enum_level: ['heating'] }, 0);
  assert.deepStrictEqual(Object.keys(ctx.values), ['enum_state']);
});

test('setValue on a mirrored enum turns one mirror off and another on', async () => {
  const ctx = fakeDevice({ enum_state: 'heating', enum_level: null });
  await mirrorStates(ctx, { enum_state: ['heating', 'in_use'] }, 0);
  assert.strictEqual(await setValue(ctx, 'enum_state', 'in_use', false, 0), true);
  assert.deepStrictEqual([ctx.values[HEATING], ctx.values[IN_USE]], [false, true]);
  // The same value id of an enum that isn't mirrored.
  await setValue(ctx, 'enum_level', 'heating', false, 0);
  assert.deepStrictEqual([ctx.values[HEATING], ctx.values[IN_USE]], [false, true]);
});

test('checkCapabilities keeps the mirrors while their enum is in the driver', async () => {
  const ctx = fakeDevice({ enum_state: 'off' });
  await mirrorStates(ctx, { enum_state: ['heating'] }, 0);
  assert.deepStrictEqual(await checkCapabilities(ctx), { added: [], removed: [] });
  ctx.driver.manifest.capabilities = [];
  assert.deepStrictEqual((await checkCapabilities(ctx)).removed, ['enum_state', HEATING]);
});
