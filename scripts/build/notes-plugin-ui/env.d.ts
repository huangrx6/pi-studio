/// <reference types="vite/client" />

declare module 'pptx-preview' {
  export type PreviewerOptionsType = {
    renderer?: string;
    width?: number;
    height?: number;
    mode?: 'list' | 'slide';
  };

  export interface PPTXPreviewer {
    currentIndex: number;
    readonly slideCount: number;
    pptx?: { width?: number; height?: number };
    load(file: ArrayBuffer): Promise<unknown>;
    preview(file: ArrayBuffer): Promise<unknown>;
    renderSingleSlide(slideIndex: number): void;
    renderNextSlide(): void;
    renderPreSlide(): void;
    destroy(): void;
  }

  export function init(dom: HTMLElement, options?: PreviewerOptionsType): PPTXPreviewer;
}
