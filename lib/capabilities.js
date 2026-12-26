'use strict';

const { sleep } = require('./timers');

/**
 * @description The sub-capability that mirrors one state of an enum capability.
 * @param {string} enumKey - Enum capability id
 * @param {string} valueId - Id of the enum value
 * @returns {string} Capability id
 */
function mirrorId(enumKey, valueId) {
  return `onoff.${enumKey}_${valueId}`;
}

/**
 * @description The device's mirrors of an enum capability (mirrorStates).
 * @param {string[]} capabilities - Capabilities of the device
 * @param {string} enumKey - Enum capability id
 * @param {Object} manifest - App manifest
 * @returns {string[]} Capability ids
 */
function mirrorsOf(capabilities, enumKey, manifest) {
  const definition = (manifest.capabilities || {})[enumKey];
  if (!definition || definition.type !== 'enum') return [];
  return capabilities.filter((c) => c.startsWith(mirrorId(enumKey, '')));
}

/**
 * @description Add and remove device capabilities so they match the driver manifest.
 * Mirrors of the driver's enum capabilities (mirrorStates) are kept.
 * @param {Object} ctx - Homey Device
 * @param {string[]} driverCapabilities - Capabilities from the driver manifest
 * @param {string[]} deviceCapabilities - Capabilities the device has now
 * @param {number} delay - Delay in ms between each add/remove
 * @returns {Promise<Object>} { added, removed }
 */
exports.updateCapabilities = async function (ctx, driverCapabilities, deviceCapabilities, delay = 500) {
  const newC = driverCapabilities.filter((d) => !deviceCapabilities.includes(d));
  const mirrors = driverCapabilities.flatMap((d) => mirrorsOf(deviceCapabilities, d, ctx.homey.manifest));
  const oldC = deviceCapabilities.filter((d) => !driverCapabilities.includes(d) && !mirrors.includes(d));

  if (newC.length === 0 && oldC.length === 0) return { added: [], removed: [] };

  ctx.log(`${ctx.getName()} - updateCapabilities - remove: ${JSON.stringify(oldC)}, add: ${JSON.stringify(newC)}`);

  for (const c of oldC) {
    await ctx.removeCapability(c).catch(ctx.error);
    await sleep(ctx, delay);
  }
  for (const c of newC) {
    await ctx.addCapability(c).catch(ctx.error);
    await sleep(ctx, delay);
  }
  return { added: newC, removed: oldC };
};

/**
 * @description Check if the driver's capabilities have changed and update the device.
 * Call (and await) from Device.onInit so a changed driver.compose.json upgrades existing devices.
 * @param {Object} ctx - Homey Device
 * @returns {Promise<Object>} { added, removed }
 */
exports.checkCapabilities = async function (ctx) {
  const driverCapabilities = ctx.driver.manifest.capabilities || [];
  const deviceCapabilities = ctx.getCapabilities();
  return exports.updateCapabilities(ctx, driverCapabilities, deviceCapabilities);
};

/**
 * @description Mirror states of enum capabilities into hidden onoff sub-capabilities, which Homey Insights logs
 * (it logs no enums). Adds "onoff.<enumKey>_<valueId>" for each state, removes mirrors no longer in the map, and
 * sets them from the enum's current value. From then on setValue on the enum keeps them in step.
 * Call from Device.onInit after checkCapabilities.
 * @param {Object} ctx - Homey Device
 * @param {Object} map - { <enumKey>: [<valueId>, ...] }
 * @param {number} delay - Delay in ms between each add/remove
 * @returns {Promise<Object>} { added, removed }
 */
exports.mirrorStates = async function (ctx, map, delay = 500) {
  const { manifest } = ctx.homey;
  const language = ctx.homey.i18n.getLanguage();
  const wanted = Object.entries(map).flatMap(([enumKey, valueIds]) => (ctx.hasCapability(enumKey) ? valueIds.map((valueId) => mirrorId(enumKey, valueId)) : []));
  const current = ctx.getCapabilities();
  const mirrors = current.flatMap((enumKey) => mirrorsOf(current, enumKey, manifest));
  const others = current.filter((c) => !mirrors.includes(c));
  const result = await exports.updateCapabilities(ctx, [...others, ...wanted], current, delay);
  // updateCapabilities keeps every mirror: drop the ones no longer wanted here.
  for (const c of mirrors.filter((m) => !wanted.includes(m))) {
    ctx.log(`${ctx.getName()} - mirrorStates - remove: ${c}`);
    await ctx.removeCapability(c).catch(ctx.error);
    result.removed.push(c);
    await sleep(ctx, delay);
  }

  ctx.mirroredStates = map;
  for (const [enumKey, valueIds] of Object.entries(map)) {
    const values = ((manifest.capabilities || {})[enumKey] || {}).values || [];
    for (const valueId of valueIds) {
      const id = mirrorId(enumKey, valueId);
      if (!ctx.hasCapability(id)) continue;
      const names = (values.find((v) => v.id === valueId) || {}).title || valueId;
      const title = typeof names === 'string' ? names : names[language] || names.en;
      await ctx
        .setCapabilityOptions(id, { title, insightsTitleTrue: `${title} - on`, insightsTitleFalse: `${title} - off`, setable: false, uiComponent: null, uiQuickAction: false })
        .catch(ctx.error);
    }
    const value = ctx.getCapabilityValue(enumKey);
    if (typeof value === 'string') await setMirrors(ctx, enumKey, value, true, 0);
  }
  return result;
};

/**
 * @description Set the mirrors of an enum capability (mirrorStates) to match its value.
 * @param {Object} ctx - Homey Device
 * @param {string} enumKey - Enum capability id
 * @param {string} value - The enum's value
 * @param {boolean} firstRun - As in setValue
 * @param {number} delay - As in setValue
 */
async function setMirrors(ctx, enumKey, value, firstRun, delay) {
  for (const valueId of (ctx.mirroredStates || {})[enumKey] || []) {
    await exports.setValue(ctx, mirrorId(enumKey, valueId), value === valueId, firstRun, delay);
  }
}

/**
 * @description Set a capability value and fire its "<key>_changed" device trigger when the value changed.
 * Triggers fire for booleans whose id starts with "is_", when a trigger "<key>_changed" (dots as
 * underscores) exists in the app manifest. Homey itself runs "<key>_changed" for custom number,
 * enum and string capabilities and "<key>_true" / "<key>_false" for booleans, so those are not fired here.
 * An enum mirrored with mirrorStates sets its mirrors too.
 * @param {Object} ctx - Homey Device
 * @param {string} key - Capability id
 * @param {any} value - New value
 * @param {boolean} firstRun - true during init: set the value but fire no triggers
 * @param {number} delay - Delay in ms before setting the value
 * @returns {Promise<boolean>} true when the value changed
 */
exports.setValue = async function (ctx, key, value, firstRun = false, delay = 10) {
  if (!ctx.hasCapability(key)) return false;

  const oldVal = ctx.getCapabilityValue(key);
  const changed = oldVal !== value;
  if (changed) ctx.log(`${ctx.getName()} - setValue - ${key}: ${oldVal} => ${value}`);

  if (delay) await sleep(ctx, delay);

  try {
    await ctx.setCapabilityValue(key, value);
  } catch (error) {
    ctx.error(`${ctx.getName()} - setValue - ${key} error: ${error}`);
    return false;
  }
  await setMirrors(ctx, key, value, firstRun, delay);

  if (changed && !firstRun) {
    if (typeof value === 'boolean' && key.startsWith('is_')) {
      const newKey = key.replace(/\./g, '_');
      const triggers = (ctx.homey.manifest.flow && ctx.homey.manifest.flow.triggers) || [];
      if (triggers.find((trigger) => trigger.id === `${newKey}_changed`)) {
        await ctx.homey.flow
          .getDeviceTriggerCard(`${newKey}_changed`)
          .trigger(ctx, { [newKey]: value })
          .then(() => ctx.log(`${ctx.getName()} - setValue - triggered ${newKey}_changed: ${value}`))
          .catch(ctx.error);
      }
    }
  }
  return changed;
};
