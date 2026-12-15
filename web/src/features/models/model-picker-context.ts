import { createContext } from 'react';
import type { ModelCatalog } from '../../types/model-types';

/** Shared directory metadata only. Each conversation owns its selection and writes. */
export const ModelPickerContext = createContext<{
  models: ModelCatalog['models'];
  defaultSelection?: ModelCatalog['defaultSelection'];
  quotaProviders: NonNullable<ModelCatalog['quotaProviders']>;
  onManage?: () => void;
}>({ models: [], quotaProviders: [] });
