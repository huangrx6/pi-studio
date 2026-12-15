import { useId, type CSSProperties } from 'react';
import {
  siClaude,
  siGithubcopilot,
  siQwen,
} from 'simple-icons';

export type EngineIconTone = 'ink' | 'muted' | 'claude' | 'qwen' | 'aider';

type EngineVectorSpec =
  | {
      kind: 'paths';
      viewBox: string;
      paths: string[];
      rects?: Array<{ x: number; y: number; width: number; height: number; rx?: number }>;
      fillRule?: 'nonzero' | 'evenodd';
      frameTileClass?: string;
    }
  | {
      kind: 'stroke';
      viewBox: string;
      paths: string[];
      circles?: Array<{ cx: number; cy: number; r: number }>;
    }
  | {
      kind: 'brand';
      brand: 'codex' | 'gemini' | 'antigravity' | 'opencode' | 'kimi' | 'codebuddy' | 'cursor' | 'kiro';
      fullBleed?: boolean;
      frameTileClass?: string;
    };

export type EngineMetaEntry = {
  shortName: string;
  badge: string;
  tone: EngineIconTone;
  vector: EngineVectorSpec;
};

/**
 * Official brand vector marks and colors for all supported Coding Agent CLIs.
 * Sources:
 * - Pi Studio: assets/pi-mark.svg
 * - Claude / OpenCode / Qwen / Cursor / GitHub Copilot: simple-icons
 * - Codex / Gemini / Antigravity / Kimi / CodeBuddy / Kiro: @lobehub/icons-static-svg (color variants)
 * - Factory Droid: factory.ai/favicon.svg (cropped to optical mark bounds)
 * All brand colors are declared in `web/src/styles/palette.css` (`--engine-*`) and monochrome marks use `currentColor`.
 */
const CODEX_PATH =
  'M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z';

const GEMINI_STAR_PATH =
  'M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z';

const ANTIGRAVITY_PATH =
  'M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z';

const KIMI_DOT_PATH =
  'M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z';

const KIMI_K_PATH =
  'M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z';

const CODEBUDDY_BG_PATH =
  'M18.821 0H5.18A5.179 5.179 0 000 5.179V18.82A5.179 5.179 0 005.179 24H18.82A5.179 5.179 0 0024 18.821V5.18A5.179 5.179 0 0018.821 0z';

const CODEBUDDY_MASCOT_PATHS = [
  'M18.777 1.647c.28-.02.536.114.972.51 1.018.926 2.437 2.828 3.318 4.452l.34.631.482.24.11.06v3.638a5.206 5.206 0 00-5.32-1.23c-.491.166-1.021.471-2.08 1.082l-6.09 3.516c-1.057.61-1.586.916-1.975 1.259a5.208 5.208 0 00-1.493 5.572c.165.49.471 1.02 1.082 2.08l.315.543h-3.26c-.685 0-1.34-.135-1.939-.377-.169-.956-.009-1.789.469-2.335.158-.18.164-.189.13-.493a11.846 11.846 0 01-.057-1.711l.02-.444-.667-1.18C2.1 15.622 1.445 14.078 1.192 12.9c-.133-.647-.125-.934.04-1.146.1-.128.427-.261.822-.334.994-.175 3.162-.017 5.575.41l.25.043.551-.487c.915-.81 1.522-1.264 2.641-1.962 1.167-.73 2.484-1.331 3.967-1.807l.476-.152.261-.688c.937-2.471 1.896-4.293 2.58-4.9.235-.21.25-.22.422-.23z',
  'M12.139 18.2a1.203 1.203 0 011.642.44l1.296 2.243a1.204 1.204 0 01-2.083 1.203l-1.296-2.243a1.203 1.203 0 01.44-1.644zM18.629 14.452a1.203 1.203 0 011.642.44l1.295 2.244a1.203 1.203 0 11-2.083 1.203l-1.295-2.243a1.203 1.203 0 01.44-1.644z',
];

const KIRO_BG_PATH =
  'M18.8 0H5.2A5.2 5.2 0 000 5.2v13.6A5.2 5.2 0 005.2 24h13.6a5.2 5.2 0 005.2-5.2V5.2A5.2 5.2 0 0018.8 0z';

const KIRO_GHOST_PATH =
  'M7.97 16.376c-1.644 3.642 1.86 4.556 4.443 2.424.76 2.39 3.608.607 4.631-1.247 2.251-4.084 1.342-8.249 1.108-9.108-1.6-5.859-9.6-5.869-10.976.03-.323 1.033-.328 2.206-.507 3.423-.09.617-.16 1.009-.393 1.655-.139.373-.323.7-.62 1.257-.458.865-.264 2.53 2.101 1.665l.224-.1h-.01l-.001.001z';

const KIRO_EYES_PATH =
  'M12.722 10.985c-.656 0-.755-.785-.755-1.252 0-.423.074-.756.218-.97a.61.61 0 01.537-.283c.229 0 .428.095.567.289.159.218.243.55.243.964 0 .785-.303 1.252-.805 1.252h-.005zm2.703 0c-.656 0-.755-.785-.755-1.252 0-.423.074-.756.219-.97a.61.61 0 01.536-.283c.229 0 .428.095.567.289.159.218.243.55.243.964 0 .785-.303 1.252-.805 1.252h-.005z';

const CURSOR_CUBE_PATHS = {
  bottom:
    'M800.004 500L923.821 571.486C923.061 572.804 921.957 573.929 920.591 574.716L804.863 641.531C801.858 643.266 798.151 643.266 795.146 641.531L679.417 574.716C678.052 573.929 676.948 572.804 676.188 571.486L800.004 500Z',
  left:
    'M800.005 357.168V500L676.188 571.486C675.427 570.168 675.004 568.647 675.004 567.072V432.928C675.004 429.774 676.686 426.865 679.418 425.285L795.141 358.47C796.646 357.602 798.323 357.168 799.999 357.168H800.005Z',
  right:
    'M923.815 428.515C923.055 427.197 921.951 426.072 920.586 425.285L804.857 358.47C803.357 357.602 801.68 357.168 800.004 357.168V500L923.821 571.486C924.581 570.168 925.005 568.647 925.005 567.072V432.928C925.005 431.348 924.587 429.838 923.821 428.515H923.815Z',
  bevel:
    'M915.156 433.518C915.857 434.728 915.954 436.281 915.156 437.663L802.764 632.323C802.008 633.641 800 633.1 800 631.584V503.311C800 502.287 799.727 501.302 799.229 500.44L915.15 433.512H915.156V433.518Z',
  top:
    'M915.155 433.518L799.233 500.445C798.741 499.588 798.023 498.86 797.134 498.345L686.049 434.209C684.731 433.453 685.272 431.445 686.788 431.445H911.566C913.162 431.445 914.459 432.307 915.155 433.518Z',
};

const OPENCODE_CORE_PATH = 'M320 224V352H192V224H320Z';
const OPENCODE_OUTER_PATH = 'M384 416H128V96H384V416ZM320 160H192V352H320V160Z';

const FACTORY_DROID_PATH =
  'M321.997 150.712C321.401 150.568 320.844 150.299 320.363 149.925C319.883 149.551 319.491 149.08 319.215 148.544C318.938 148.008 318.783 147.42 318.76 146.821C318.738 146.22 318.848 145.624 319.084 145.07C327.226 125.716 330.819 110.23 325.021 103.747C309.666 86.5471 248.085 120.749 228.451 132.333C227.925 132.642 227.337 132.837 226.728 132.903C226.118 132.969 225.501 132.906 224.918 132.719C224.336 132.531 223.801 132.223 223.351 131.815C222.902 131.407 222.548 130.909 222.313 130.356C214.06 111.043 205.384 97.6094 196.589 97.0268C173.279 95.4688 154.491 162.187 148.991 183.932C148.844 184.515 148.57 185.06 148.188 185.528C147.805 185.998 147.323 186.381 146.775 186.651C146.227 186.921 145.626 187.072 145.012 187.094C144.399 187.116 143.788 187.009 143.221 186.778C123.406 178.825 107.545 175.316 100.914 180.98C83.305 195.978 118.315 256.126 130.175 275.304C130.492 275.816 130.692 276.391 130.76 276.987C130.829 277.582 130.765 278.186 130.573 278.755C130.381 279.325 130.065 279.847 129.647 280.286C129.228 280.725 128.718 281.07 128.15 281.298C108.384 289.359 94.6306 297.834 94.0272 306.424C92.439 329.192 160.74 347.544 183.01 352.916C183.605 353.061 184.16 353.33 184.64 353.704C185.118 354.077 185.509 354.548 185.785 355.083C186.061 355.618 186.215 356.205 186.237 356.803C186.26 357.402 186.151 357.998 185.916 358.551C177.773 377.905 174.181 393.398 179.979 399.874C195.334 417.074 256.921 382.877 276.556 371.293C277.081 370.984 277.67 370.789 278.28 370.722C278.889 370.655 279.507 370.717 280.09 370.905C280.673 371.093 281.207 371.402 281.657 371.81C282.106 372.219 282.46 372.717 282.694 373.271C290.947 392.578 299.616 406.012 308.417 406.601C331.728 408.153 350.516 341.44 356.009 319.688C356.157 319.106 356.432 318.562 356.816 318.094C357.2 317.625 357.682 317.243 358.231 316.974C358.779 316.705 359.381 316.554 359.995 316.533C360.608 316.511 361.219 316.619 361.786 316.85C381.601 324.803 397.455 328.304 404.093 322.648C421.702 307.65 386.684 247.495 374.825 228.317C374.51 227.804 374.312 227.229 374.245 226.634C374.177 226.039 374.242 225.436 374.434 224.868C374.626 224.299 374.941 223.777 375.358 223.338C375.775 222.899 376.284 222.552 376.85 222.323C396.623 214.261 410.376 205.786 410.973 197.196C412.568 174.428 344.26 156.078 321.997 150.712ZM295.254 128.885C299.734 136.73 276.646 189 259.474 225.561C259.186 226.172 258.715 226.682 258.121 227.024C257.528 227.365 256.842 227.521 256.155 227.47C255.468 227.419 254.814 227.164 254.28 226.739C253.746 226.314 253.358 225.739 253.169 225.093C246.234 201.322 238.306 173.392 229.824 149.683C229.491 148.752 229.508 147.736 229.871 146.817C230.235 145.897 230.921 145.133 231.808 144.662C252.989 133.363 289.234 118.358 295.254 128.885ZM193.746 135.355C202.589 137.807 224.103 190.714 238.424 228.426C238.664 229.056 238.699 229.742 238.527 230.393C238.354 231.044 237.983 231.627 237.461 232.065C236.939 232.503 236.292 232.775 235.608 232.844C234.923 232.913 234.234 232.775 233.632 232.45C211.501 220.453 185.694 206.159 162.529 195.253C161.622 194.823 160.901 194.093 160.493 193.192C160.085 192.292 160.018 191.279 160.303 190.335C167.12 167.736 181.865 132.069 193.746 135.355ZM126.652 210.04C134.676 205.664 188.197 228.216 225.621 244.989C226.248 245.269 226.771 245.73 227.12 246.31C227.47 246.889 227.629 247.56 227.577 248.23C227.524 248.901 227.264 249.54 226.828 250.062C226.393 250.582 225.805 250.962 225.143 251.147C200.813 257.921 172.211 265.664 147.937 273.949C146.985 274.272 145.946 274.255 145.007 273.9C144.067 273.545 143.286 272.876 142.805 272.011C131.257 251.322 115.867 215.92 126.652 210.04ZM133.275 309.188C135.779 300.551 189.952 279.537 228.562 265.548C229.207 265.315 229.91 265.28 230.576 265.448C231.243 265.617 231.84 265.98 232.288 266.49C232.736 266.999 233.015 267.631 233.085 268.299C233.155 268.968 233.015 269.641 232.682 270.23C220.392 291.846 205.758 317.053 194.592 339.672C194.156 340.561 193.409 341.269 192.486 341.668C191.563 342.068 190.525 342.134 189.557 341.853C166.42 335.235 129.905 320.792 133.275 309.188ZM209.739 374.722C205.252 366.884 228.347 314.608 245.519 278.054C245.806 277.442 246.279 276.931 246.872 276.59C247.465 276.249 248.151 276.093 248.838 276.144C249.525 276.194 250.179 276.45 250.713 276.875C251.247 277.3 251.634 277.874 251.824 278.521C258.759 302.285 266.686 330.222 275.169 353.932C275.499 354.862 275.481 355.877 275.117 356.795C274.752 357.713 274.064 358.475 273.178 358.945C252.004 370.223 215.752 385.256 209.76 374.722H209.739ZM311.247 368.252C302.397 365.807 280.883 312.894 266.562 275.182C266.322 274.55 266.285 273.862 266.458 273.21C266.63 272.559 267.003 271.974 267.526 271.536C268.049 271.097 268.697 270.826 269.382 270.758C270.068 270.69 270.759 270.83 271.361 271.157C293.485 283.154 319.299 297.455 342.457 308.362C343.366 308.789 344.089 309.519 344.497 310.42C344.905 311.321 344.971 312.335 344.683 313.28C337.872 335.912 323.128 371.544 311.247 368.252ZM378.341 293.566C370.31 297.949 316.795 275.391 279.365 258.618C278.738 258.338 278.215 257.877 277.866 257.297C277.516 256.718 277.357 256.047 277.409 255.377C277.461 254.706 277.722 254.067 278.158 253.546C278.593 253.025 279.181 252.646 279.843 252.461C304.18 245.687 332.775 237.943 357.049 229.658C358.003 229.335 359.043 229.353 359.984 229.709C360.925 230.065 361.706 230.737 362.188 231.603C373.729 252.285 389.119 287.693 378.341 293.566ZM371.718 194.419C369.207 203.063 315.041 224.077 276.431 238.066C275.784 238.3 275.08 238.335 274.413 238.167C273.746 237.999 273.148 237.635 272.698 237.124C272.249 236.613 271.972 235.98 271.903 235.31C271.833 234.641 271.975 233.966 272.311 233.377C284.594 211.768 299.228 186.554 310.394 163.935C310.833 163.048 311.58 162.343 312.502 161.945C313.425 161.546 314.462 161.481 315.429 161.76C338.566 168.413 375.081 182.815 371.718 194.419Z';

export const ENGINE_META: Record<string, EngineMetaEntry> = {
  'pi-studio': {
    shortName: 'Weave',
    badge: '内置',
    tone: 'ink',
    vector: {
      kind: 'paths',
      viewBox: '0 0 64 64',
      paths: [
        'M3 17C1.5 12 4 9 8.5 9C11.7 9 13.4 10.7 14.3 13.7L20.7 35.6L14.8 53.4C13.3 52.2 12.4 50.6 11.8 48.5Z',
        'M16.7 54.6L27.4 19.6C28.9 14.3 35.2 14.3 36.8 19.6L43.6 41.7L40 53.2C38.1 52.1 36.8 50.2 36.1 47.8L32 34.5L27.9 47.8C26.4 53.1 22.7 56.4 16.7 54.6Z',
        'M42 54.5L53.7 13.7C54.5 10.6 56.3 9 59 9C62.9 9 64.6 12.4 63.4 16.8L54.2 48.6C52.6 54.1 47.3 56.3 42 54.5Z',
      ],
    },
  },
  'claude-code': {
    shortName: 'Claude',
    badge: 'Anthropic',
    tone: 'claude',
    vector: {
      kind: 'paths',
      viewBox: '0 0 24 24',
      paths: [siClaude.path],
    },
  },
  codex: {
    shortName: 'Codex',
    badge: 'OpenAI',
    tone: 'ink',
    vector: {
      kind: 'brand',
      brand: 'codex',
    },
  },
  'gemini-cli': {
    shortName: 'Gemini',
    badge: 'Google',
    tone: 'ink',
    vector: {
      kind: 'brand',
      brand: 'gemini',
    },
  },
  'antigravity-cli': {
    shortName: 'Antigravity',
    badge: 'Google',
    tone: 'ink',
    vector: {
      kind: 'brand',
      brand: 'antigravity',
    },
  },
  opencode: {
    shortName: 'OpenCode',
    badge: 'OSS',
    tone: 'ink',
    vector: {
      kind: 'brand',
      brand: 'opencode',
      frameTileClass: 'is-opencode-tile',
    },
  },
  'qwen-code': {
    shortName: 'Qwen',
    badge: '阿里',
    tone: 'qwen',
    vector: {
      kind: 'paths',
      viewBox: '0 0 24 24',
      paths: [siQwen.path],
    },
  },
  'kimi-cli': {
    shortName: 'Kimi',
    badge: '月之暗面',
    tone: 'ink',
    vector: {
      kind: 'brand',
      brand: 'kimi',
    },
  },
  'codebuddy-cli': {
    shortName: 'CodeBuddy',
    badge: '腾讯',
    tone: 'ink',
    vector: {
      kind: 'brand',
      brand: 'codebuddy',
      fullBleed: true,
    },
  },
  'cursor-agent': {
    shortName: 'Cursor',
    badge: 'Cursor',
    tone: 'ink',
    vector: {
      kind: 'brand',
      brand: 'cursor',
      frameTileClass: 'is-cursor-tile',
    },
  },
  'kiro-cli': {
    shortName: 'Kiro',
    badge: 'AWS ACP',
    tone: 'ink',
    vector: {
      kind: 'brand',
      brand: 'kiro',
      fullBleed: true,
    },
  },
  'copilot-cli': {
    shortName: 'Copilot',
    badge: 'GitHub',
    tone: 'ink',
    vector: {
      kind: 'paths',
      viewBox: '0 0 24 24',
      paths: [siGithubcopilot.path],
    },
  },
  'factory-droid': {
    shortName: 'Droid',
    badge: 'Factory',
    tone: 'ink',
    vector: {
      kind: 'paths',
      viewBox: '86 86 336 336',
      paths: [FACTORY_DROID_PATH],
      frameTileClass: 'is-factory-tile',
    },
  },
  'pi-cli': {
    shortName: 'Pi CLI',
    badge: '外部',
    tone: 'ink',
    vector: {
      kind: 'paths',
      viewBox: '0 0 24 24',
      paths: ['M3 5.25h18v2.5h-3.25V19h-2.6V7.75H9.1V19H6.5V7.75H3z'],
    },
  },
  aider: {
    shortName: 'Aider',
    badge: 'OSS',
    tone: 'aider',
    vector: {
      kind: 'paths',
      viewBox: '0 0 24 24',
      paths: [
        'M5.4 3h13.2A2.4 2.4 0 0121 5.4v13.2a2.4 2.4 0 01-2.4 2.4H5.4A2.4 2.4 0 013 18.6V5.4A2.4 2.4 0 015.4 3zm0 2a.4.4 0 00-.4.4v13.2a.4.4 0 00.4.4h13.2a.4.4 0 00.4-.4V5.4a.4.4 0 00-.4-.4H5.4zm6.45 4.1c2.55 0 4.35 1.72 4.35 4.2v3.7h-2.1v-1.15c-.58.84-1.5 1.3-2.65 1.3-2.18 0-3.75-1.56-3.75-3.95 0-2.45 1.66-4.1 4.15-4.1zm-.08 2.02c-1.22 0-1.97.86-1.97 2.08 0 1.24.75 2.08 1.97 2.08 1.24 0 2.03-.84 2.03-2.08 0-1.22-.79-2.08-2.03-2.08z',
      ],
      fillRule: 'evenodd',
    },
  },
  'custom-acp': {
    shortName: 'ACP',
    badge: '自定义',
    tone: 'muted',
    vector: {
      kind: 'stroke',
      viewBox: '0 0 24 24',
      paths: ['M8 11.1L15.8 7.9', 'M8 12.9l7.8 3.2'],
      circles: [
        { cx: 5.8, cy: 12, r: 2.3 },
        { cx: 18.2, cy: 7, r: 2.3 },
        { cx: 18.2, cy: 17, r: 2.3 },
      ],
    },
  },
  'custom-cli': {
    shortName: 'CLI',
    badge: '自定义',
    tone: 'muted',
    vector: {
      kind: 'stroke',
      viewBox: '0 0 24 24',
      paths: ['M5 7.5L10.5 12 5 16.5', 'M12.5 16.5H19.5'],
    },
  },
};

function BrandEngineSvg({
  brand,
  size,
  className,
}: {
  brand: 'codex' | 'gemini' | 'antigravity' | 'opencode' | 'kimi' | 'codebuddy' | 'cursor' | 'kiro';
  size: number;
  className?: string;
}) {
  const uid = useId();
  switch (brand) {
    case 'codex':
      return (
        <svg className={className} width={size} height={size} viewBox="2 2 20 20" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id={`${uid}-codex`} gradientUnits="userSpaceOnUse" x1="12" x2="12" y1="3" y2="21">
              <stop stopColor="var(--engine-codex-start)" />
              <stop offset="0.5" stopColor="var(--engine-codex-mid)" />
              <stop offset="1" stopColor="var(--engine-codex-end)" />
            </linearGradient>
          </defs>
          <path d={CODEX_PATH} fill={`url(#${uid}-codex)`} />
        </svg>
      );
    case 'gemini':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id={`${uid}-g`} gradientUnits="userSpaceOnUse" x1="7" x2="11" y1="15.5" y2="12">
              <stop stopColor="var(--engine-google-green)" />
              <stop offset="1" stopColor="var(--engine-google-green)" stopOpacity="0" />
            </linearGradient>
            <linearGradient id={`${uid}-r`} gradientUnits="userSpaceOnUse" x1="8" x2="11.5" y1="5.5" y2="11">
              <stop stopColor="var(--engine-google-red)" />
              <stop offset="1" stopColor="var(--engine-google-red)" stopOpacity="0" />
            </linearGradient>
            <linearGradient id={`${uid}-y`} gradientUnits="userSpaceOnUse" x1="3.5" x2="17.5" y1="13.5" y2="12">
              <stop stopColor="var(--engine-google-yellow)" />
              <stop offset="0.46" stopColor="var(--engine-google-yellow)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={GEMINI_STAR_PATH} fill="var(--engine-google-blue)" />
          <path d={GEMINI_STAR_PATH} fill={`url(#${uid}-g)`} />
          <path d={GEMINI_STAR_PATH} fill={`url(#${uid}-r)`} />
          <path d={GEMINI_STAR_PATH} fill={`url(#${uid}-y)`} />
        </svg>
      );
    case 'antigravity':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <defs>
            <radialGradient id={`${uid}-r`} gradientUnits="userSpaceOnUse" cx="19" cy="6" r="10">
              <stop stopColor="var(--engine-google-red)" />
              <stop offset="1" stopColor="var(--engine-google-red)" stopOpacity="0" />
            </radialGradient>
            <radialGradient id={`${uid}-y`} gradientUnits="userSpaceOnUse" cx="9" cy="4" r="9.5">
              <stop stopColor="var(--engine-google-yellow)" />
              <stop offset="1" stopColor="var(--engine-google-yellow)" stopOpacity="0" />
            </radialGradient>
            <radialGradient id={`${uid}-g`} gradientUnits="userSpaceOnUse" cx="4.5" cy="14" r="9">
              <stop stopColor="var(--engine-google-green)" />
              <stop offset="1" stopColor="var(--engine-google-green)" stopOpacity="0" />
            </radialGradient>
          </defs>
          <path d={ANTIGRAVITY_PATH} fill="var(--engine-google-blue)" />
          <path d={ANTIGRAVITY_PATH} fill={`url(#${uid}-r)`} />
          <path d={ANTIGRAVITY_PATH} fill={`url(#${uid}-y)`} />
          <path d={ANTIGRAVITY_PATH} fill={`url(#${uid}-g)`} />
        </svg>
      );
    case 'kimi':
      return (
        <svg className={className} width={size} height={size} viewBox="1.5 -1.5 23 23" fill="none" aria-hidden="true">
          <path d={KIMI_DOT_PATH} fill="var(--engine-kimi-dot)" />
          <path d={KIMI_K_PATH} fill="currentColor" />
        </svg>
      );
    case 'codebuddy':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <defs>
            <radialGradient
              id={`${uid}-cb`}
              cx="0"
              cy="0"
              r="1"
              gradientUnits="userSpaceOnUse"
              gradientTransform="matrix(-9.00009 -16 16 -9.00009 21 24.5)"
            >
              <stop stopColor="var(--engine-codebuddy-start)" />
              <stop offset="1" stopColor="var(--engine-codebuddy-end)" />
            </radialGradient>
          </defs>
          <path d={CODEBUDDY_BG_PATH} fill={`url(#${uid}-cb)`} />
          {CODEBUDDY_MASCOT_PATHS.map((d, idx) => (
            <path key={idx} d={d} fill="var(--engine-on-badge)" />
          ))}
        </svg>
      );
    case 'opencode':
      return (
        <svg className={className} width={size} height={size} viewBox="80 80 352 352" fill="none" aria-hidden="true">
          <path d={OPENCODE_CORE_PATH} fill="var(--engine-opencode-core)" />
          <path d={OPENCODE_OUTER_PATH} fill="currentColor" fillRule="evenodd" clipRule="evenodd" />
        </svg>
      );
    case 'cursor':
      return (
        <svg className={className} width={size} height={size} viewBox="655 355 290 290" fill="none" aria-hidden="true">
          <path d={CURSOR_CUBE_PATHS.bottom} fill="var(--engine-cursor-face-bottom)" />
          <path d={CURSOR_CUBE_PATHS.left} fill="var(--engine-cursor-face-left)" />
          <path d={CURSOR_CUBE_PATHS.right} fill="var(--engine-cursor-face-right)" />
          <path d={CURSOR_CUBE_PATHS.bevel} fill="var(--engine-cursor-bevel)" />
          <path d={CURSOR_CUBE_PATHS.top} fill="var(--engine-on-badge)" />
        </svg>
      );
    case 'kiro':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d={KIRO_BG_PATH} fill="var(--engine-kiro)" />
          <path d={KIRO_GHOST_PATH} fill="var(--engine-on-badge)" />
          <path d={KIRO_EYES_PATH} fill="var(--engine-kiro-eye)" />
        </svg>
      );
  }
}

function EngineVectorSvg({
  vector,
  size,
  className,
}: {
  vector: EngineVectorSpec;
  size: number;
  className?: string;
}) {
  if (vector.kind === 'brand') {
    return <BrandEngineSvg brand={vector.brand} size={size} className={className} />;
  }
  if (vector.kind === 'stroke') {
    return (
      <svg
        className={className}
        width={size}
        height={size}
        viewBox={vector.viewBox}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {vector.paths.map((d, idx) => (
          <path key={idx} d={d} />
        ))}
        {vector.circles?.map((c, idx) => (
          <circle key={idx} cx={c.cx} cy={c.cy} r={c.r} />
        ))}
      </svg>
    );
  }
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox={vector.viewBox}
      fill="currentColor"
      fillRule={vector.fillRule}
      clipRule={vector.fillRule}
      aria-hidden="true"
    >
      {vector.paths.map((d, idx) => (
        <path key={idx} d={d} />
      ))}
      {vector.rects?.map((r, idx) => (
        <rect key={idx} x={r.x} y={r.y} width={r.width} height={r.height} rx={r.rx} />
      ))}
    </svg>
  );
}

export function TeamEngineIcon({
  engineId,
  size = 14,
  variant = 'glyph',
  className = '',
}: {
  engineId?: string;
  size?: number;
  variant?: 'glyph' | 'framed';
  className?: string;
}) {
  const entry = ENGINE_META[engineId || 'pi-studio'] || ENGINE_META['pi-studio'];
  if (variant === 'framed') {
    const isFullBleed = entry.vector.kind === 'brand' && Boolean(entry.vector.fullBleed);
    const tileClass = 'frameTileClass' in entry.vector && entry.vector.frameTileClass
      ? ` ${entry.vector.frameTileClass}`
      : '';
    const glyphSize = isFullBleed ? size : Math.max(12, Math.round(size * 0.64));
    const frameStyle = { width: `${size}px`, height: `${size}px` } as CSSProperties;
    return (
      <span
        className={`tm-engine-icon-frame is-${entry.tone}${isFullBleed ? ' is-fullbleed' : ''}${tileClass}${className ? ` ${className}` : ''}`}
        style={frameStyle}
        aria-hidden="true"
      >
        <EngineVectorSvg vector={entry.vector} size={glyphSize} className="tm-engine-svg" />
      </span>
    );
  }
  return (
    <span
      className={`tm-engine-icon-glyph is-${entry.tone}${className ? ` ${className}` : ''}`}
      aria-hidden="true"
    >
      <EngineVectorSvg vector={entry.vector} size={size} className="tm-engine-svg" />
    </span>
  );
}

export function TeamEngineBadge({
  engineId = 'pi-studio',
  engineModel,
  available,
}: {
  engineId?: string;
  engineModel?: string;
  available?: boolean;
}) {
  const entry = ENGINE_META[engineId] || ENGINE_META['pi-studio'];
  return (
    <span className="tm-engine-pill" title={engineModel ? `${entry.shortName} · ${engineModel}` : entry.shortName}>
      {available !== undefined && (
        <span className={`tm-engine-dot ${available ? 'is-online' : 'is-missing'}`} aria-hidden="true" />
      )}
      <TeamEngineIcon engineId={engineId} size={13} />
      <span>{entry.shortName}</span>
      {engineModel && <small>{engineModel}</small>}
    </span>
  );
}
