import { NgModule, ModuleWithProviders } from '@angular/core';
import { DB_CONFIG } from './tokens/db-config.token';
import { DBConfig } from './tokens/db-config.interface';
import { CommonModule } from '@angular/common';

@NgModule({
  imports: [
    CommonModule,
  ],
  providers: []
})
export class FormlyUtilsModule {
  static forRoot(config: DBConfig): ModuleWithProviders<FormlyUtilsModule> {
    return {
      ngModule: FormlyUtilsModule,
      providers: [
        { provide: DB_CONFIG, useValue: config },
      ]
    };
  }
}
