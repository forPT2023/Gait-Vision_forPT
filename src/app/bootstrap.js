function readPreference(key, storage) {
  try {
    return (storage === undefined ? globalThis.localStorage : storage)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writePreference(key, value, storage) {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    if (!target) return false;
    if (value === null) target.removeItem(key);
    else target.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function hasStoredConsent({ localStorageRef } = {}) {
  return readPreference('hasConsented', localStorageRef) === 'true';
}

export function persistConsent({ localStorageRef } = {}) {
  return writePreference('hasConsented', 'true', localStorageRef);
}

export function getStoredPatientId({ localStorageRef } = {}) {
  return readPreference('lastPatientId', localStorageRef) || '';
}

export function buildStoredPatientIdState({ localStorageRef, validatePatientId }) {
  const value = getStoredPatientId({ localStorageRef });
  if (!value) {
    return { value: '', submitDisabled: true };
  }

  const validation = validatePatientId(value);
  return {
    value,
    submitDisabled: !validation.valid
  };
}

export function persistPatientId({ localStorageRef, patientId }) {
  return writePreference('lastPatientId', patientId, localStorageRef);
}

export function clearStoredPatientId({ localStorageRef } = {}) {
  return writePreference('lastPatientId', null, localStorageRef);
}

export function clearAppPreferences({ localStorageRef, includeConsent = false } = {}) {
  const removedPatient = clearStoredPatientId({ localStorageRef });
  const removedConsent = !includeConsent || writePreference('hasConsented', null, localStorageRef);
  return removedPatient && removedConsent;
}
