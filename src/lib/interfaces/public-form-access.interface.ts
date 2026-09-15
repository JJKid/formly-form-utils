import { FormlyFieldConfig } from '@ngx-formly/core';

export interface PublicFormAccessSession {
  formId: string;
  /** Immutable publication selected by the backend. Absent on an older stored permission. */
  publicationVersionId?: string;
  accessSource: 'catalog' | 'shared-link';
  formReadToken: string;
  formReadExpiresAt: string;
  responseSubmissionToken: string;
  responseSubmissionExpiresAt: string;
  permissions: {
    canReadForm: boolean;
    canSubmitAnswers: boolean;
  };
  responsePolicy: {
    allowMultipleResponses: boolean;
    maxResponsesAllowed?: number;
  };
}

export interface PublicFormDefinition {
  formId: string;
  /** Immutable publication represented by these fields; absent in an older offline copy. */
  publicationVersionId?: string;
  title: string;
  description?: string;
  projectId?: string;
  formlyFields: FormlyFieldConfig[];
}

/** Keep this pair for one capture instead of rereading a replaceable session cache. */
export interface PublicFormDefinitionAccess {
  definition: PublicFormDefinition;
  accessSession: PublicFormAccessSession;
}
