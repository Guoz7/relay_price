import { useId, type CSSProperties } from "react";

interface Props {
  family: string;
  size?: number;
  className?: string;
}

/**
 * Crisp inline vector brand marks for model vendor/family tabs & badges.
 * Zero external requests, dark-mode safe, legible at 13-18px.
 */
export function ModelFamilyLogo({ family, size = 14, className = "" }: Props) {
  const uid = useId();
  const key = (family || "").trim().toLowerCase();
  const style: CSSProperties = { width: size, height: size };
  const base = `inline-block shrink-0 ${className}`.trim();

  switch (key) {
    case "all":
      return (
        <svg viewBox="0 0 24 24" fill="none" style={style} className={base} aria-hidden="true">
          <path
            d="M12.7 2.6c.4 2.7-1.1 4.4-2.5 5.8C8.8 9.8 7.5 11.4 7.5 14a4.5 4.5 0 0 0 9 0c0-1.6-.7-3.1-1.7-4.3-.2 1.2-.9 2-1.9 2.3.7-2.2 1.1-5.4-.2-9.4Z"
            fill="#F97316"
          />
          <path
            d="M12 11.8c-1.4 1.1-2 2.2-2 3.4a2 2 0 1 0 4 0c0-1.1-.6-2.2-2-3.4Z"
            fill="#FDE047"
          />
        </svg>
      );

    case "claude":
    case "anthropic":
      return (
        <svg viewBox="0 0 24 24" fill="none" style={style} className={base} aria-hidden="true">
          <g stroke="#D97757" strokeWidth="2.3" strokeLinecap="round">
            <line x1="12" y1="3" x2="12" y2="21" />
            <line x1="3" y1="12" x2="21" y2="12" />
            <line x1="5.6" y1="5.6" x2="18.4" y2="18.4" />
            <line x1="18.4" y1="5.6" x2="5.6" y2="18.4" />
          </g>
          <circle cx="12" cy="12" r="2.2" fill="#D97757" />
        </svg>
      );

    case "gpt":
    case "openai":
      return (
        <svg viewBox="0 0 24 24" fill="none" style={style} className={base} aria-hidden="true">
          <g stroke="#10A37F" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 3.2a4.3 4.3 0 0 1 3.9 2.5 4.3 4.3 0 0 1 4.4 5.5 4.3 4.3 0 0 1-1.7 5.2 4.3 4.3 0 0 1-5.7 3.8 4.3 4.3 0 0 1-6.2-.8 4.3 4.3 0 0 1-2.8-5.7 4.3 4.3 0 0 1 1.7-5.2A4.3 4.3 0 0 1 12 3.2Z" />
            <polygon points="12,8.4 15.1,10.2 15.1,13.8 12,15.6 8.9,13.8 8.9,10.2" />
            <line x1="12" y1="8.4" x2="15.7" y2="5.9" />
            <line x1="15.1" y1="10.2" x2="19.6" y2="11.2" />
            <line x1="15.1" y1="13.8" x2="17.2" y2="17.6" />
            <line x1="12" y1="15.6" x2="8.3" y2="18.1" />
            <line x1="8.9" y1="13.8" x2="4.4" y2="12.8" />
            <line x1="8.9" y1="10.2" x2="6.8" y2="6.4" />
          </g>
        </svg>
      );

    case "deepseek":
      return (
        <svg viewBox="0 0 24 24" fill="none" style={style} className={base} aria-hidden="true">
          <path
            d="M20.5 10.6c-.9-2.8-3.6-4.8-6.9-4.8-2.9 0-5.4 1.6-6.7 4-.9-.6-2-.9-3.1-.7-.5.1-.7.7-.3 1.1.9.8 1.5 1.8 1.6 3.1.2 3.3 3.2 5.9 7.3 5.9 4.7 0 8.5-3.1 8.5-7 0-.6-.1-1.1-.4-1.6Z"
            fill="#4D6BFE"
          />
          <circle cx="15.6" cy="11.4" r="1.2" fill="#FFFFFF" />
          <path d="M12.4 7.6c.4-1.5 1.6-2.6 3.1-2.8" stroke="#4D6BFE" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      );

    case "gemini":
    case "google":
      return (
        <svg viewBox="0 0 24 24" fill="none" style={style} className={base} aria-hidden="true">
          <defs>
            <linearGradient id={`rp-gemini-${uid}`} x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#4285F4" />
              <stop offset="55%" stopColor="#9B72CB" />
              <stop offset="100%" stopColor="#D96570" />
            </linearGradient>
          </defs>
          <path
            d="M12 2.2C12.8 7.5 16.5 11.2 21.8 12 16.5 12.8 12.8 16.5 12 21.8 11.2 16.5 7.5 12.8 2.2 12 7.5 11.2 11.2 7.5 12 2.2Z"
            fill={`url(#rp-gemini-${uid})`}
          />
        </svg>
      );

    case "qwen":
    case "alibaba":
      return (
        <svg viewBox="0 0 24 24" fill="none" style={style} className={base} aria-hidden="true">
          <path
            d="M12 2.5 19.8 7v10L12 21.5 4.2 17V7L12 2.5Z"
            fill="#615CED"
            fillOpacity="0.16"
            stroke="#615CED"
            strokeWidth="1.9"
            strokeLinejoin="round"
          />
          <path
            d="M12 6.8 16.5 9.4v5.2L12 17.2l-4.5-2.6V9.4L12 6.8Z"
            fill="#615CED"
          />
          <circle cx="12" cy="12" r="1.9" fill="#FFFFFF" />
        </svg>
      );

    case "grok":
    case "xai":
      return (
        <svg viewBox="0 0 24 24" fill="none" style={style} className={base} aria-hidden="true">
          <path
            d="M18.4 6.2A8.2 8.2 0 1 0 19.6 15"
            stroke="currentColor"
            strokeWidth="2.3"
            strokeLinecap="round"
          />
          <line x1="6.4" y1="18.2" x2="19.8" y2="4.2" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
        </svg>
      );

    case "glm":
    case "zhipu":
      return (
        <svg viewBox="0 0 24 24" fill="none" style={style} className={base} aria-hidden="true">
          <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="#2563EB" />
          <path
            d="M7.5 8h9l-9 8h9"
            stroke="#FFFFFF"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "minimax":
      return (
        <svg viewBox="0 0 24 24" fill="none" style={style} className={base} aria-hidden="true">
          <defs>
            <linearGradient id={`rp-mm-${uid}`} x1="3" y1="4" x2="21" y2="20" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#F43F5E" />
              <stop offset="100%" stopColor="#FB923C" />
            </linearGradient>
          </defs>
          <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill={`url(#rp-mm-${uid})`} />
          <path
            d="M6.8 15.8V9.2l2.6 4.4 2.6-4.4 2.6 4.4 2.6-4.4v6.6"
            stroke="#FFFFFF"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "kimi":
    case "moonshot":
      return (
        <svg viewBox="0 0 24 24" fill="none" style={style} className={base} aria-hidden="true">
          <path
            d="M15.8 4.2a8.2 8.2 0 1 0 4.6 13.7A7 7 0 0 1 15.8 4.2Z"
            fill="currentColor"
          />
          <circle cx="17.8" cy="7.2" r="2.2" fill="#38BDF8" />
        </svg>
      );

    case "llama":
    case "meta":
      return (
        <svg viewBox="0 0 24 24" fill="none" style={style} className={base} aria-hidden="true">
          <path
            d="M4.2 15.2c0-3.2 2-6.6 4.3-6.6 1.6 0 2.7 1.4 3.5 3.1.8-1.7 1.9-3.1 3.5-3.1 2.3 0 4.3 3.4 4.3 6.6 0 1.8-1 3.1-2.5 3.1-1.8 0-3-1.8-4.5-4.3l-.8-1.3-.8 1.3c-1.5 2.5-2.7 4.3-4.5 4.3-1.5 0-2.5-1.3-2.5-3.1Z"
            stroke="#0668E1"
            strokeWidth="2.1"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "mistral":
      return (
        <svg viewBox="0 0 24 24" fill="none" style={style} className={base} aria-hidden="true">
          <rect x="3" y="4" width="4" height="4" fill="#FACC15" />
          <rect x="17" y="4" width="4" height="4" fill="#FACC15" />
          <rect x="3" y="8" width="8" height="4" fill="#FB923C" />
          <rect x="13" y="8" width="8" height="4" fill="#FB923C" />
          <rect x="3" y="12" width="18" height="4" fill="#F97316" />
          <rect x="3" y="16" width="4" height="4" fill="#EA580C" />
          <rect x="10" y="16" width="4" height="4" fill="#EA580C" />
          <rect x="17" y="16" width="4" height="4" fill="#EA580C" />
        </svg>
      );

    case "doubao":
    case "bytedance":
      return (
        <svg viewBox="0 0 24 24" fill="none" style={style} className={base} aria-hidden="true">
          <circle cx="12" cy="12" r="9.2" fill="#3B82F6" />
          <circle cx="9.2" cy="11.2" r="1.4" fill="#FFFFFF" />
          <circle cx="14.8" cy="11.2" r="1.4" fill="#FFFFFF" />
          <path d="M9.4 15c.7.9 1.6 1.3 2.6 1.3s1.9-.4 2.6-1.3" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );

    default:
      return null;
  }
}
