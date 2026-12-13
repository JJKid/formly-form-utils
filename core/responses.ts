import type { FormlyFieldConfig } from '@ngx-formly/core';

type SurveyResponseValue = string | number | boolean | null | SurveyResponseValue[] | { [key: string]: SurveyResponseValue };
type SurveyResponseRecord = Record<string, SurveyResponseValue>;

/** Converts an external Formly model into the JSON-safe record persisted by PouchDB. */
export function normalizeSurveyResponseRecord(value: unknown): SurveyResponseRecord {
  if (!isPlainRecord(value)) {
    throw new TypeError('A survey response must be a JSON object indexed by response key.');
  }
  return normalizeRecord(value);
}

function normalizeRecord(value: Record<string, unknown>): SurveyResponseRecord {
  const result: SurveyResponseRecord = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) {
      Object.defineProperty(result, key, { value: normalizeResponseValue(item, key), enumerable: true });
    }
  }
  return result;
}

function normalizeResponseValue(value: unknown, path: string): SurveyResponseValue {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new TypeError(`Survey response "${path}" must contain a finite number.`);
    }
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => normalizeResponseValue(item, `${path}[${index}]`));
  }
  if (isPlainRecord(value)) {
    return normalizeRecord(value);
  }
  throw new TypeError(`Survey response "${path}" contains a value that cannot be stored as JSON.`);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

/** Convert the active Formly model to response columns without inferring a source platform. */
export function serializeFormlyResponses(model: Record<string, unknown>, fields: FormlyFieldConfig[]): SurveyResponseRecord {
  const output: Record<string, unknown> = { ...model };
  const ungrouped = fields.reduce<FormlyFieldConfig[]>((items, field) => {
    if (field.fieldGroup?.length && !field.key) items.push(...flattenLayoutGroups(field.fieldGroup));
    else items.push(field);
    return items;
  }, []);
  for (const field of ungrouped) {
    const key = Array.isArray(field.key) && field.key.length === 1 ? String(field.key[0])
      : typeof field.key === 'string' || typeof field.key === 'number' ? String(field.key) : '';
    if (field.fieldGroup?.length) {
      if (key) {
        delete output[key];
        const nested = serializeFormlyResponses(asRecord(model[key]), field.fieldGroup);
        for (const [childKey, value] of Object.entries(nested)) output[`${key}_${childKey}`] = value;
      }
      continue;
    }
    if (!key) continue;
    const props = field.props ?? {};
    const value = model[key];
    const selected = props['responseEncoding']?.selectedValue ?? true;
    const unselected = props['responseEncoding']?.unselectedValue ?? false;
    const encode = (item: unknown): unknown => {
      if (item === null || item === undefined || item === '') return item;
      // Nested Formly checkbox values are boolean UI state; flat columns are already encoded.
      if (item === true) return selected;
      if (item === false) return unselected;
      return item;
    };
    const matrix = props['matrix'];
    if (matrix && Array.isArray(matrix.rows) && Array.isArray(matrix.columns)) {
      delete output[key];
      if (field.hide && field.resetOnHide !== false) {
        for (const row of matrix.rows) {
          if (matrix.mode === 'single') delete output[`${key}_${row.code}`];
          else for (const column of matrix.columns) delete output[`${key}_${row.code}_${column.code}`];
        }
        continue;
      }
      const rows = asRecord(value);
      for (const row of matrix.rows) {
        const rowKey = `${key}_${row.code}`;
        if (matrix.mode === 'single') output[rowKey] = rows[row.code] ?? model[rowKey] ?? null;
        else for (const column of matrix.columns) {
          const cellKey = `${rowKey}_${column.code}`;
          const nestedValue = asRecord(rows[row.code])[column.code];
          // Matrix controls already store the declared encoding, including inverse booleans.
          output[cellKey] = nestedValue !== undefined ? nestedValue : model[cellKey] ?? null;
        }
      }
    } else if (Array.isArray(props['subquestions'])) {
      delete output[key];
      for (const item of props['subquestions']) {
        const itemKey = `${key}_${item.code}`;
        output[itemKey] = asRecord(value)[item.code] ?? model[itemKey] ?? null;
      }
    } else if (field.type === 'ranking' && Array.isArray(value)) {
      delete output[key];
      value.forEach((item, index) => { output[`${key}_${index + 1}`] = item; });
    } else if (props['multiple'] && Array.isArray(props.options)) {
      delete output[key];
      for (const option of props.options) {
        const code = String(option.value ?? option.code);
        if (code === props['otherResponse']?.code) continue;
        const itemKey = `${key}_${code}`;
        output[itemKey] = Array.isArray(value) && value.length > 0
          ? value.includes(option.value ?? option.code) ? selected : unselected
          : model[itemKey] !== undefined ? model[itemKey] : encode(asRecord(value)[code] ?? null);
      }
    }
  }
  return normalizeSurveyResponseRecord(output);
}

function flattenLayoutGroups(fields: FormlyFieldConfig[]): FormlyFieldConfig[] {
  return fields.reduce<FormlyFieldConfig[]>((items, field) => {
    if (!field.key && field.fieldGroup?.length) items.push(...flattenLayoutGroups(field.fieldGroup));
    else items.push(field);
    return items;
  }, []);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
