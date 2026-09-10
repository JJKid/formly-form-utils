import { FormlyFieldConfig } from '@ngx-formly/core';

export interface PublicFormAccessSession {
  formId: string;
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
  title: string;
  description?: string;
  projectId?: string;
  formlyFields: FormlyFieldConfig[];
}
