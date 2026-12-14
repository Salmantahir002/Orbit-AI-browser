import { useId, type ReactNode } from 'react'

export function ZenBrandIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 6H20L9 18H20"
        stroke="#ffffff"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="15.5" cy="11.5" r="1.5" fill="#ffffff" />
    </svg>
  )
}

export function GeminiBrandIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 2L13.8 8.2C14.4 10.2 16 11.8 18 12.4L24 14.2L18 16C16 16.6 14.4 18.2 13.8 20.2L12 26.4L10.2 20.2C9.6 18.2 8 16.6 6 16L0 14.2L6 12.4C8 11.8 9.6 10.2 10.2 8.2L12 2Z"
        transform="scale(0.8) translate(3, 3)"
        fill="#ffffff"
      />
    </svg>
  )
}

export function AnthropicBrandIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M14 4L7 20H10.5L12 16.5H17L18.5 20H22L15 4H14ZM12.9 13.5L14.5 9.5L16.1 13.5H12.9Z"
        fill="#ffffff"
      />
      <path d="M2.5 20L6 4H9.5L6 20H2.5Z" fill="#ffffff" opacity="0.6" />
    </svg>
  )
}

// New OpenAI / ChatGPT blossom mark (2025 rebrand, even-odd silhouette + cutouts).
const CHATGPT_BLOSSOM_PATH =
  'M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z'

export function OpenAiBrandIcon({ size = 18, color = 'currentColor' }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={color} fillRule="evenodd" aria-hidden="true">
      <path d={CHATGPT_BLOSSOM_PATH} />
    </svg>
  )
}

export function OpenAiCodexBrandIcon({ size = 18 }: { size?: number }) {
  return <OpenAiBrandIcon size={size} color="#ffffff" />
}

export function NvidiaBrandIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8.88 15.65c-1.3-.14-2.19-.92-2.25-2.04-.05-1.08.79-1.94 2.07-2.14.6-.1 1.57-.04 2.29.15v2.85c-.63.8-1.4 1.25-2.11 1.18zm0-5.52c-2.21.16-3.8 1.7-3.72 3.63.08 2 1.88 3.51 4.21 3.57.93.02 1.99-.31 3-1v1.31h1.52V9.82c-1.52-.29-3.35-.29-5.01.09zm5.01 7.7c-1.58.87-3.33 1.26-4.9 1.15-3.98-.27-7.02-3.19-7.07-6.87C1.86 8.27 4.88 5.14 8.99 4.77c2.1-.19 4.24.33 5.98 1.49l-1.13 1.25c-1.4-.9-3.15-1.32-4.83-1.16-3.23.3-5.65 2.8-5.6 5.8.05 2.91 2.49 5.27 5.69 5.48 1.29.09 2.71-.23 3.98-.94l.8 1.15z" />
    </svg>
  )
}

export function RouterBrandIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="6" cy="12" r="3" stroke="#ffffff" strokeWidth="2" />
      <circle cx="18" cy="6" r="3" stroke="#ffffff" strokeWidth="2" />
      <circle cx="18" cy="18" r="3" stroke="#ffffff" strokeWidth="2" />
      <path d="M8.5 10.8L15.5 7.2M8.5 13.2L15.5 16.8" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

export function CustomBrandIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="1.8" aria-hidden="true">
      <rect x="3" y="4" width="18" height="6" rx="2" />
      <rect x="3" y="14" width="18" height="6" rx="2" />
      <circle cx="6.5" cy="7" r="0.8" fill="#ffffff" />
      <circle cx="6.5" cy="17" r="0.8" fill="#ffffff" />
      <line x1="14" y1="7" x2="17" y2="7" />
      <line x1="14" y1="17" x2="17" y2="17" />
    </svg>
  )
}

export function CloudflareBrandIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z" />
    </svg>
  )
}

export function OpenRouterBrandIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" stroke="#8b5cf6" strokeWidth="2.2" />
      <path d="M8 12L12 8L16 12L12 16Z" fill="#a78bfa" />
      <circle cx="12" cy="12" r="1.5" fill="#ffffff" />
    </svg>
  )
}

export function TokenRouterBrandIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" stroke="#0284c7" strokeWidth="2.2" />
      <path d="M8 9H16M12 9V17" stroke="#38bdf8" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="15" cy="15" r="1.8" fill="#0284c7" />
    </svg>
  )
}

export function NaraRouterBrandIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3.5" y="3.5" width="7.5" height="7.5" rx="2" fill="#10b981" />
      <rect x="13" y="13" width="7.5" height="7.5" rx="2" fill="#34d399" />
      <path d="M11 7H14.5C15.9 7 17 8.1 17 9.5V13" stroke="#10b981" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

export function OpenAdapterBrandIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3.5" y="4.5" width="17" height="15" rx="3" stroke="#f59e0b" strokeWidth="2.2" />
      <circle cx="8.5" cy="12" r="2" fill="#fbbf24" />
      <circle cx="15.5" cy="12" r="2" fill="#fbbf24" />
      <path d="M10.5 12H13.5" stroke="#f59e0b" strokeWidth="2.2" />
    </svg>
  )
}

// Claude and Google Antigravity marks, from LobeHub icons (MIT,
// @lobehub/icons-static-svg: claude-color.svg, antigravity-color.svg).

export function ClaudeBrandIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#D97757"
        d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"
      />
    </svg>
  )
}

/** The Antigravity arch: its outline masks blurred colour blobs. */
const ANTIGRAVITY_OUTLINE =
  'M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z'

// [path, fill, filter x, y, width, height, blur]
const ANTIGRAVITY_BLOBS: ReadonlyArray<readonly [string, string, number, number, number, number, number]> = [
  ['M-1.018-3.992c-.408 3.591 2.686 6.89 6.91 7.37 4.225.48 7.98-2.043 8.387-5.633.408-3.59-2.686-6.89-6.91-7.37-4.225-.479-7.98 2.043-8.387 5.633z', '#FFE432', -3.288, -11.917, 19.838, 17.587, 1.117],
  ['M15.269 7.747c1.058 4.557 5.691 7.374 10.348 6.293 4.657-1.082 7.575-5.653 6.516-10.21-1.058-4.556-5.691-7.374-10.348-6.292-4.657 1.082-7.575 5.653-6.516 10.21z', '#FC413D', 4.251, -13.493, 38.9, 38.565, 5.4],
  ['M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z', '#00B95C', -21.889, -10.592, 40.955, 36.517, 4.591],
  ['M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z', '#00B95C', -21.889, -10.592, 40.955, 36.517, 4.591],
  ['M-7.608 14.703c3.352 3.424 9.126 3.208 12.896-.483 3.77-3.69 4.108-9.459.756-12.883C2.69-2.087-3.083-1.871-6.853 1.82c-3.77 3.69-4.108 9.458-.755 12.883z', '#00B95C', -19.099, -10.278, 36.632, 36.595, 4.591],
  ['M9.932 27.617c1.04 4.482 5.384 7.303 9.7 6.3 4.316-1.002 6.971-5.448 5.93-9.93-1.04-4.483-5.384-7.304-9.7-6.301-4.316 1.002-6.971 5.448-5.93 9.93z', '#3186FF', 0.981, 8.758, 33.533, 34.087, 4.363],
  ['M2.572-8.185C.392-3.329 2.778 2.472 7.9 4.771c5.122 2.3 11.042.227 13.222-4.63 2.18-4.855-.205-10.656-5.327-12.955-5.122-2.3-11.042-.227-13.222 4.63z', '#FBBC04', -6.143, -21.659, 35.978, 35.276, 3.954],
  ['M-3.267 38.686c-5.277-2.072 3.742-19.117 5.984-24.83 2.243-5.712 8.34-8.664 13.616-6.592 5.278 2.071 11.533 13.482 9.29 19.195-2.242 5.713-23.613 14.298-28.89 12.227z', '#3186FF', -11.96, -0.46, 45.114, 46.523, 3.531],
  ['M28.71 17.471c-1.413 1.649-5.1.808-8.236-1.878-3.135-2.687-4.531-6.201-3.118-7.85 1.412-1.649 5.1-.808 8.235 1.878s4.532 6.2 3.119 7.85z', '#749BFF', 10.485, 0.58, 25.094, 24.054, 3.159],
  ['M18.163 9.077c5.81 3.93 12.502 4.19 14.946.577 2.443-3.612-.287-9.727-6.098-13.658-5.81-3.931-12.502-4.19-14.946-.577-2.443 3.612.287 9.727 6.098 13.658z', '#FC413D', 5.833, -12.467, 33.508, 30.007, 2.669],
  ['M-.915 2.684c-1.44 3.473-.97 6.967 1.05 7.804 2.02.837 4.824-1.3 6.264-4.772 1.44-3.473.97-6.967-1.05-7.804-2.02-.837-4.824 1.3-6.264 4.772z', '#FFEE48', -8.355, -8.876, 22.194, 26.151, 3.303],
]

export function AntigravityBrandIcon({ size = 18 }: { size?: number }) {
  // Mask and filter ids must be unique per copy: the dialog can show this mark twice.
  const uid = 'ag' + useId().replace(/[^a-zA-Z0-9]/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <mask id={`${uid}-mask`} maskUnits="userSpaceOnUse" x="0" y="1" width="24" height="23">
        <path d={ANTIGRAVITY_OUTLINE} fill="#fff" />
      </mask>
      <g mask={`url(#${uid}-mask)`}>
        {ANTIGRAVITY_BLOBS.map(([d, fill], index) => (
          <g key={index} filter={`url(#${uid}-blur${index})`}>
            <path d={d} fill={fill} />
          </g>
        ))}
      </g>
      <defs>
        {ANTIGRAVITY_BLOBS.map(([, , x, y, width, height, blur], index) => (
          <filter
            key={index}
            id={`${uid}-blur${index}`}
            x={x}
            y={y}
            width={width}
            height={height}
            filterUnits="userSpaceOnUse"
            colorInterpolationFilters="sRGB"
          >
            <feFlood floodOpacity="0" result="BackgroundImageFix" />
            <feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
            <feGaussianBlur stdDeviation={blur} />
          </filter>
        ))}
      </defs>
    </svg>
  )
}

/** The brand mark for a provider id, falling back to a generic one. */
export function ProviderLogo({ id, size = 18 }: { id?: string | null; size?: number }): ReactNode {
  if (!id) return <ZenBrandIcon size={size} />
  const norm = id.toLowerCase()
  if (norm === 'opencode' || norm.includes('zen')) return <ZenBrandIcon size={size} />
  // Subscription providers have their own marks; matched before the broader brand rules.
  if (norm === 'claude-code') return <ClaudeBrandIcon size={size} />
  if (norm === 'antigravity') return <AntigravityBrandIcon size={size} />
  if (norm === 'openai-codex' || norm === 'openai_codex') return <OpenAiCodexBrandIcon size={size} />
  if (norm.includes('gemini') || norm.includes('google')) return <GeminiBrandIcon size={size} />
  if (norm.includes('anthropic') || norm.includes('claude')) return <AnthropicBrandIcon size={size} />
  if (norm.includes('openai') || norm.includes('gpt')) return <OpenAiBrandIcon size={size} />
  if (norm.includes('nvidia') || norm.includes('nim')) return <NvidiaBrandIcon size={size} />
  if (norm.includes('cloudflare') || norm.includes('workers_ai') || norm.includes('cf')) return <CloudflareBrandIcon size={size} />
  if (norm.includes('openrouter')) return <OpenRouterBrandIcon size={size} />
  if (norm.includes('tokenrouter')) return <TokenRouterBrandIcon size={size} />
  if (norm.includes('nara')) return <NaraRouterBrandIcon size={size} />
  if (norm.includes('openadapter') || norm.includes('adapter')) return <OpenAdapterBrandIcon size={size} />
  if (norm.includes('agentrouter') || norm.includes('router')) return <RouterBrandIcon size={size} />
  return <CustomBrandIcon size={size} />
}
