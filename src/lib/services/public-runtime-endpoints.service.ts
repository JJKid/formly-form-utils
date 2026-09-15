import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  FormlyPublicRuntimeEndpoints,
  FormlyPublicRuntimeManifest,
} from '../tokens/formly-runtime-config.interface';
import { ConfigService } from './config.service';
import { getPublicRuntimeContext } from './public-runtime-context';

@Injectable({
  providedIn: 'root',
})
export class PublicRuntimeEndpointsService {
  private endpointsPromise?: Promise<FormlyPublicRuntimeEndpoints>;
  private endpointContext = '';

  constructor(
    private readonly http: HttpClient,
    private readonly configService: ConfigService,
  ) {}

  async getEndpoints(): Promise<FormlyPublicRuntimeEndpoints> {
    const context = JSON.stringify([getPublicRuntimeContext(this.configService), this.configService.getPublicRuntimeManifestPath(), this.configService.getConfiguredPublicRuntimeEndpoints()]);
    if (this.endpointContext !== context) {
      this.endpointsPromise = undefined;
      this.endpointContext = context;
    }
    if (!this.endpointsPromise) {
      const pending = this.loadEndpoints().then((result) => {
        if (this.endpointContext !== context) throw new Error('Public runtime context changed while loading endpoints.');
        return result;
      }).catch((error) => {
        if (this.endpointsPromise === pending) this.endpointsPromise = undefined;
        throw error;
      });
      this.endpointsPromise = pending;
    }
    return this.endpointsPromise;
  }

  private async loadEndpoints(): Promise<FormlyPublicRuntimeEndpoints> {
    const configured = this.configService.getConfiguredPublicRuntimeEndpoints();
    if (this.hasAllEndpoints(configured)) {
      return this.normalizeEndpoints(configured);
    }

    const apiBaseUrl = this.configService.getApiBaseUrl();
    if (!apiBaseUrl) {
      throw new Error('BFF/forms base URL is not configured.');
    }

    const manifest = await firstValueFrom(this.http.get<FormlyPublicRuntimeManifest>(
      `${apiBaseUrl}${this.configService.getPublicRuntimeManifestPath()}`,
    ));
    return this.normalizeEndpoints({
      ...(manifest?.endpoints ?? {}),
      ...configured,
    });
  }

  private hasAllEndpoints(
    endpoints: Partial<FormlyPublicRuntimeEndpoints>,
  ): endpoints is FormlyPublicRuntimeEndpoints {
    return !!(
      endpoints.renewCatalogAccess
      && endpoints.listPublishedForms
      && endpoints.openPublishedForm
      && endpoints.exchangeSharedLinkCode
      && endpoints.getFormDefinition
      && endpoints.submitFormAnswers
    );
  }

  private normalizeEndpoints(endpoints: Partial<FormlyPublicRuntimeEndpoints>): FormlyPublicRuntimeEndpoints {
    if (!this.hasAllEndpoints(endpoints)) {
      throw new Error('Public runtime manifest is missing required endpoints.');
    }

    return {
      renewCatalogAccess: this.configService.normalizeBffPath(endpoints.renewCatalogAccess, 'renewCatalogAccess'),
      listPublishedForms: this.configService.normalizeBffPath(endpoints.listPublishedForms, 'listPublishedForms'),
      openPublishedForm: this.configService.normalizeBffPath(endpoints.openPublishedForm, 'openPublishedForm'),
      exchangeSharedLinkCode: this.configService.normalizeBffPath(
        endpoints.exchangeSharedLinkCode,
        'exchangeSharedLinkCode',
      ),
      getFormDefinition: this.configService.normalizeBffPath(endpoints.getFormDefinition, 'getFormDefinition'),
      submitFormAnswers: this.configService.normalizeBffPath(endpoints.submitFormAnswers, 'submitFormAnswers'),
    };
  }
}
