import { serializeFormlyResponses } from 'formly-form-utils/core';

describe('serializeFormlyResponses', () => {
  it('preserves literal keys and does not revive hidden reset matrix aliases', () => {
    const matrix = { mode: 'number', rows: [{ code: 'R' }], columns: [{ code: 'C' }] };
    expect(serializeFormlyResponses({ 'A.B': 'literal' }, [{ key: ['A.B'], type: 'input' }]) as unknown).toEqual({ 'A.B': 'literal' });
    const field = { key: ['Q.1'], hide: true, props: { matrix } };
    expect(serializeFormlyResponses({ 'Q.1_R_C': 7 }, [field]) as unknown).toEqual({});
    expect(serializeFormlyResponses({ 'Q.1': { R: { C: 7 } } }, [{ ...field, resetOnHide: false }]) as unknown).toEqual({ 'Q.1_R_C': 7 });
  });
  it('exports numeric and dual-scale cells without merging scales or treating zero as missing', () => {
    const columns = [{ code: '0' }, { code: '1' }];
    const fields = [{ key: 'Q01', props: { matrix: { mode: 'dual-single', rows: [{ code: 'R1' }], columns } } },
      { key: 'Q02', props: { matrix: { mode: 'number', rows: [{ code: 'R1' }], columns } } }];
    expect(serializeFormlyResponses({ Q01: { R1: { '0': 'A1', '1': 'A1' } }, Q02: { R1: { '0': 0 } } }, fields) as unknown)
      .toEqual({ Q01_R1_0: 'A1', Q01_R1_1: 'A1', Q02_R1_0: 0, Q02_R1_1: null });
  });
  it('uses declared encoding and preserves unanswered values', () => {
    const fields = [{ key: 'Q01', type: 'select', props: { multiple: true,
      options: [{ value: 'A1', label: 'Option 1' }, { value: 'A2', label: 'Option 2' }],
      responseEncoding: { selectedValue: 'Y', unselectedValue: 'N' } } }];
    expect(serializeFormlyResponses({ Q01: ['A1'] }, fields) as unknown).toEqual({ Q01_A1: 'Y', Q01_A2: 'N' });
    expect(serializeFormlyResponses({}, fields) as unknown).toEqual({ Q01_A1: null, Q01_A2: null });
    expect(serializeFormlyResponses({ Q01_A1: 'N' }, fields) as unknown).toEqual({ Q01_A1: 'N', Q01_A2: null });
  });
  it('flattens nested custom groups and matrices without restoring containers from layout groups', () => {
    const fields = [
      { fieldGroup: [{ key: 'CUSTOM', fieldGroup: [{ key: 'Q01', type: 'input' }] }] },
      { fieldGroup: [{ key: 'Q02', props: { matrix: { mode: 'single', rows: [{ code: 'R1' }], columns: [{ code: 'C1' }] } } }] },
    ];
    expect(serializeFormlyResponses({ CUSTOM: { Q01: 'Answer' }, Q02: { R1: 'C1' } }, fields) as unknown)
      .toEqual({ CUSTOM_Q01: 'Answer', Q02_R1: 'C1' });
  });
});
