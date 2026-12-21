import React, { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowDown,
  ArrowRight,
  Bell,
  BellOff,
  Camera,
  Check,
  Clock,
  CornerDownRight,
  Download,
  EyeOff,
  Film,
  Home,
  KeyRound,
  Laptop,
  Layers,
  Link2,
  Lock,
  MessageCircle,
  Mic,
  MoreVertical,
  Nfc,
  Pause,
  Play,
  Plus,
  PlusSquare,
  QrCode,
  Redo2,
  Settings,
  Share,
  Shield,
  Smartphone,
  SunMedium,
  Type,
  Undo2,
  User,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { BitsWordmark } from './BitsLogos';
import { isIosDevice } from '../utils/pushClient';

interface LandingPageProps {
  accentColor: string;
  /** Signup is invite-only: true on a phone that was invited earlier, or on a new server. */
  canCreateAccount?: boolean;
  /** True when a signed-in user visits /welcome or /about directly. */
  signedIn?: boolean;
  onOpenApp?: () => void;
  onGetStarted: () => void;
  onSignIn: () => void;
}

type MockupScreen = 'circle' | 'feed' | 'activity' | 'prompt' | 'talk' | 'studio';
export type InstallDevice = 'ios' | 'android' | 'desktop';

export function detectInstallDevice(): InstallDevice {
  if (isIosDevice()) return 'ios';
  if (typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || '')) return 'android';
  return 'desktop';
}

function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    nav.standalone === true ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches)
  );
}

const MOCKUP_TABS: Array<{ id: MockupScreen; label: string }> = [
  { id: 'circle', label: 'Circle' },
  { id: 'feed', label: 'Feed' },
  { id: 'activity', label: 'Activity' },
  { id: 'prompt', label: 'Daily Prompt' },
  { id: 'talk', label: 'Voice Talk' },
  { id: 'studio', label: 'Video Studio' },
];

const WAVE_BARS = [24, 48, 72, 36, 86, 62, 42, 92, 54, 78, 34, 68, 84, 46, 60, 30, 52, 74, 40, 26];

/** Mirrors the real 3-icon floating dock: [Activity Bell, Feed Home, Profile+Circle User]. */
const MockupDock: React.FC<{ active: 'activity' | 'feed' | 'profile'; unread?: boolean }> = ({
  active,
  unread = true,
}) => (
  <div className="pt-1 flex justify-center">
    <div className="p-1 rounded-full bg-[#24221E]/88 backdrop-blur-xl border border-[#F2EDE3]/12 shadow-lg flex items-center gap-1">
      {(
        [
          { id: 'activity', icon: Bell },
          { id: 'feed', icon: Home },
          { id: 'profile', icon: User },
        ] as const
      ).map(({ id, icon: Icon }) => {
        const isOn = active === id;
        return (
          <span
            key={id}
            className={`relative w-10 h-7 rounded-full flex items-center justify-center transition-colors ${
              isOn ? 'bg-[#9AB38E] text-[#171C15]' : 'text-[#BEB6A7]'
            }`}
          >
            <Icon className="w-3.5 h-3.5 stroke-[2.2]" />
            {id === 'activity' && unread && !isOn && (
              <span className="absolute top-1.5 right-2.5 w-1.5 h-1.5 rounded-full bg-[#ff453a] ring-1 ring-[#24221E]" />
            )}
          </span>
        );
      })}
    </div>
  </div>
);

/**
 * Full responsive product website for bits (/welcome).
 * Positioned around close-friends intimacy (you only follow people you know), the shared
 * 10-minute Daily Prompt ritual, and low-pressure slices of everyday life.
 */
export const LandingPage: React.FC<LandingPageProps> = ({
  accentColor,
  canCreateAccount = false,
  signedIn = false,
  onOpenApp,
  onGetStarted,
  onSignIn,
}) => {
  const device = detectInstallDevice();
  const installed = isRunningStandalone();
  const [activeMockup, setActiveMockup] = useState<MockupScreen>('circle');
  const [showInviteCard, setShowInviteCard] = useState(false);
  const [feedMuted, setFeedMuted] = useState(true);
  const [promptUnlocked, setPromptUnlocked] = useState(true);
  const [talkPlaying, setTalkPlaying] = useState(false);

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="min-h-full w-full bg-[var(--bg-grouped)] text-[var(--label-primary)] selection:bg-[var(--warm-accent)] selection:text-[var(--warm-accent-fg)]">
      {/* Subtle warm ambient glow behind hero */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 h-[520px] opacity-35"
        style={{
          background:
            'radial-gradient(ellipse 68% 48% at 50% -10%, var(--warm-tint) 0%, transparent 72%)',
        }}
      />

      {/* Sticky glass top navigation */}
      <header className="sticky top-0 z-40 border-b border-[var(--separator)] bg-[var(--glass-chrome)] backdrop-blur-xl safe-top">
        <div className="mx-auto max-w-6xl px-5 sm:px-8 h-16 flex items-center justify-between gap-4">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              scrollToSection('top');
            }}
            className="flex items-center gap-2.5 focus:outline-none"
            aria-label="bits home"
          >
            <BitsWordmark fontSize={26} accentColor={accentColor} />
          </a>

          <nav
            aria-label="Page sections"
            className="hidden md:flex items-center gap-7 text-[13.5px] font-medium text-[var(--label-secondary)]"
          >
            <button
              type="button"
              onClick={() => scrollToSection('circle')}
              className="hover:text-[var(--label-primary)] transition-colors cursor-pointer"
            >
              The Idea
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('prompt')}
              className="hover:text-[var(--label-primary)] transition-colors cursor-pointer"
            >
              Daily Prompt
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('features')}
              className="hover:text-[var(--label-primary)] transition-colors cursor-pointer"
            >
              Everyday Life
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('privacy')}
              className="hover:text-[var(--label-primary)] transition-colors cursor-pointer"
            >
              Privacy
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('install')}
              className="hover:text-[var(--label-primary)] transition-colors cursor-pointer"
            >
              Get the App
            </button>
          </nav>

          <div className="flex items-center gap-2">
            {signedIn ? (
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={onOpenApp ?? onSignIn}
                className="h-9 px-4 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[13px] font-bold flex items-center gap-1.5 cursor-pointer shadow-sm"
              >
                <span>Open bits</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </motion.button>
            ) : (
              <>
                {canCreateAccount && (
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.96 }}
                    onClick={onGetStarted}
                    className="h-9 px-4 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[13px] font-bold flex items-center gap-1.5 cursor-pointer shadow-sm"
                  >
                    <span>Get Started</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </motion.button>
                )}
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  onClick={onSignIn}
                  className={`h-9 px-4 rounded-full text-[13px] font-semibold flex items-center gap-1.5 cursor-pointer ${
                    canCreateAccount
                      ? 'bg-[var(--bg-secondary)] text-[var(--label-primary)]'
                      : 'bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] font-bold shadow-sm'
                  }`}
                >
                  <span>Sign In</span>
                  {!canCreateAccount && <ArrowRight className="w-3.5 h-3.5" />}
                </motion.button>
              </>
            )}
          </div>
        </div>
      </header>

      <main id="top" className="relative z-10">
        {/* ================================================================= */}
        {/* 1. HERO: Close-Friends Positioning + Interactive Phone Stage      */}
        {/* ================================================================= */}
        <section className="mx-auto max-w-6xl px-5 sm:px-8 pt-10 pb-16 lg:pt-20 lg:pb-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-10 items-center">
            {/* Left Copy Column */}
            <div className="lg:col-span-6 space-y-6 text-left">
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[var(--warm-tint)] border border-[var(--warm-accent)]/25 text-[var(--warm-accent)] text-[12px] font-semibold">
                <span className="w-1.5 h-1.5 rounded-full bg-current" />
                Invite-only · Real friends
              </div>

              <h1 className="font-display text-[36px] sm:text-[48px] lg:text-[56px] font-bold leading-[1.06] tracking-[-0.035em]">
                Only follow people you actually know.
              </h1>

              <p className="text-[16px] sm:text-[18px] leading-relaxed text-[var(--label-secondary)] max-w-xl">
                A small private place for the friends you actually text back. Connect through a
                real-life invite, trade unscripted slices of your day, and catch up in two minutes
                flat.
              </p>

              {/* Hero CTAs */}
              <div className="flex flex-wrap items-center gap-3 pt-1">
                {signedIn ? (
                  <>
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.97 }}
                      onClick={onOpenApp ?? onSignIn}
                      className="h-12 px-7 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[15px] font-bold inline-flex items-center gap-2 cursor-pointer shadow-md"
                    >
                      <span>Open bits</span>
                      <ArrowRight className="w-4 h-4" />
                    </motion.button>
                    <button
                      type="button"
                      onClick={() => scrollToSection('install')}
                      className="h-12 px-6 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[14.5px] font-semibold inline-flex items-center gap-2 cursor-pointer"
                    >
                      <span>How to install</span>
                      <ArrowDown className="w-4 h-4 text-[var(--warm-accent)]" />
                    </button>
                  </>
                ) : canCreateAccount ? (
                  <>
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.97 }}
                      onClick={onGetStarted}
                      className="h-12 px-7 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[15px] font-bold inline-flex items-center gap-2 cursor-pointer shadow-md"
                    >
                      <span>Create Account</span>
                      <ArrowRight className="w-4 h-4" />
                    </motion.button>
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.97 }}
                      onClick={onSignIn}
                      className="h-12 px-6 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[14.5px] font-semibold cursor-pointer"
                    >
                      Sign In
                    </motion.button>
                  </>
                ) : (
                  <>
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.97 }}
                      onClick={onSignIn}
                      className="h-12 px-7 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[15px] font-bold inline-flex items-center gap-2 cursor-pointer shadow-md"
                    >
                      <span>Sign In</span>
                      <ArrowRight className="w-4 h-4" />
                    </motion.button>
                    <button
                      type="button"
                      onClick={() => scrollToSection('install')}
                      className="h-12 px-6 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[14.5px] font-semibold inline-flex items-center gap-2 cursor-pointer"
                    >
                      <span>How to install</span>
                      <ArrowDown className="w-4 h-4 text-[var(--warm-accent)]" />
                    </button>
                  </>
                )}
              </div>

              {!signedIn && !canCreateAccount && (
                <p className="text-[13px] text-[var(--label-secondary)] flex items-center gap-2">
                  <Lock className="w-3.5 h-3.5 text-[var(--warm-accent)] shrink-0" />
                  <span>bits is invite-only. Scan a friend&apos;s QR code or invite link to join.</span>
                </p>
              )}

              {/* Three crisp proof pills */}
              <div className="grid grid-cols-3 gap-2.5 pt-2 max-w-md">
                <div className="ios-card rounded-[18px] p-3 text-center space-y-1">
                  <QrCode className="w-4 h-4 text-[var(--warm-accent)] mx-auto" />
                  <p className="text-[12px] font-semibold">Meet to connect</p>
                </div>
                <div className="ios-card rounded-[18px] p-3 text-center space-y-1">
                  <Clock className="w-4 h-4 text-[var(--warm-accent)] mx-auto" />
                  <p className="text-[12px] font-semibold">One daily prompt</p>
                </div>
                <div className="ios-card rounded-[18px] p-3 text-center space-y-1">
                  <Camera className="w-4 h-4 text-[var(--warm-accent)] mx-auto" />
                  <p className="text-[12px] font-semibold">Camera only</p>
                </div>
              </div>
            </div>

            {/* Right Column: Interactive iPhone Mockup Stage (Live App UI) */}
            <div className="lg:col-span-6 flex flex-col items-center gap-5">
              {/* Interactive Screen Switcher Pills */}
              <div
                role="tablist"
                aria-label="Interactive app screens"
                className="flex flex-wrap justify-center gap-1 p-1.5 rounded-full bg-[var(--bg-card)] border border-[var(--separator)] shadow-sm"
              >
                {MOCKUP_TABS.map((tab) => {
                  const selected = activeMockup === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => setActiveMockup(tab.id)}
                      className={`px-3 py-1.5 rounded-full text-[11.5px] font-semibold transition-colors cursor-pointer ${
                        selected
                          ? 'bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] shadow-xs'
                          : 'text-[var(--label-secondary)] hover:text-[var(--label-primary)]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              {/* Realistic iPhone Hardware Frame */}
              <div className="relative w-full max-w-[310px] sm:max-w-[330px]">
                {/* Ambient halo behind phone */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -inset-6 rounded-[64px] blur-3xl opacity-30"
                  style={{ background: 'radial-gradient(circle, var(--warm-accent) 0%, transparent 70%)' }}
                />

                <div className="relative rounded-[48px] bg-[#24221E] p-[10px] shadow-[0_28px_80px_rgba(27,26,23,0.42)] ring-1 ring-[#F2EDE3]/14">
                  <div className="relative aspect-[9/19.2] w-full rounded-[38px] overflow-hidden bg-[#1B1A17] text-[#F2EDE3] flex flex-col">
                    {/* Dynamic Island + Status Bar */}
                    <div className="pointer-events-none absolute inset-x-0 top-0 z-30 px-6 pt-3 flex items-center justify-between text-[11px] font-semibold text-[#F2EDE3]/95">
                      <span className="tabular-nums">9:41</span>
                      <div className="w-[82px] h-[22px] rounded-full bg-black ring-1 ring-white/10" />
                      <span className="text-[10px] tracking-tight">5G</span>
                    </div>

                    <AnimatePresence mode="wait">
                      {/* 1. CIRCLE (Inside Profile: Bits | Talk | Circle) */}
                      {activeMockup === 'circle' && (
                        <motion.div
                          key="screen-circle"
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.18 }}
                          data-testid="mockup-circle-screen"
                          className="relative flex-1 bg-[#1B1A17] pt-11 px-3.5 pb-3.5 flex flex-col justify-between gap-2.5"
                        >
                          <div className="space-y-2.5">
                            {/* Compact Own Profile Header */}
                            <div className="flex items-center justify-between px-0.5">
                              <div className="flex items-center gap-2">
                                <span className="w-8 h-8 rounded-full bg-[#57704F] text-[#FBF8F1] text-[10.5px] font-bold flex items-center justify-center ring-1 ring-[#F2EDE3]/15">
                                  RY
                                </span>
                                <div className="leading-tight">
                                  <p className="text-[12.5px] font-bold">Ryan</p>
                                  <p className="text-[10px] text-[#BEB6A7]">@ryan · 4 close friends</p>
                                </div>
                              </div>
                              <span className="w-7 h-7 rounded-full bg-[#2F2C27] text-[#BEB6A7] flex items-center justify-center">
                                <Settings className="w-3.5 h-3.5" />
                              </span>
                            </div>

                            {/* Real 3-Segment Profile Switcher: Bits | Talk | Circle */}
                            <div className="grid grid-cols-3 p-0.5 rounded-[12px] bg-[#2F2C27] text-[10.5px] font-semibold">
                              <span className="py-1 text-center text-[#BEB6A7]">Bits</span>
                              <span className="py-1 text-center text-[#BEB6A7]">Talk</span>
                              <span className="py-1 text-center rounded-[9px] bg-[#24221E] text-[#F2EDE3] shadow-2xs">
                                Circle
                              </span>
                            </div>

                            {/* Interactive Add a Friend Card <-> Live 10s QR Invite */}
                            <button
                              type="button"
                              onClick={() => setShowInviteCard((v) => !v)}
                              aria-label={showInviteCard ? 'Show circle list' : 'Show in-person invite code'}
                              className="w-full text-left rounded-[20px] bg-gradient-to-br from-[#25231E] to-[#322E27] border border-[#F2EDE3]/12 p-3 cursor-pointer transition-transform active:scale-[0.98]"
                            >
                              {showInviteCard ? (
                                <div className="flex items-center gap-3">
                                  <div className="w-14 h-14 rounded-[12px] bg-[#FBF8F1] p-1.5 grid grid-cols-3 gap-0.5 shrink-0">
                                    {[1, 1, 1, 1, 0, 1, 1, 1, 0].map((on, i) => (
                                      <span
                                        key={i}
                                        className={`rounded-[2px] ${on ? 'bg-[#1B1A17]' : 'bg-[#9AB38E]'}`}
                                      />
                                    ))}
                                  </div>
                                  <div className="min-w-0">
                                    <span className="inline-flex items-center gap-1 text-[9.5px] font-bold uppercase tracking-[0.07em] text-[#9AB38E]">
                                      <Clock className="w-2.5 h-2.5" />
                                      Rotates every 10s
                                    </span>
                                    <p className="font-display text-[13px] font-bold mt-0.5">
                                      Scan in person
                                    </p>
                                    <p className="text-[10px] text-[#BEB6A7] leading-snug">
                                      Or send a one-time link to someone you know. Tap to flip back.
                                    </p>
                                  </div>
                                </div>
                              ) : (
                                <div className="flex items-center justify-between gap-2">
                                  <div>
                                    <span className="text-[9px] font-bold uppercase tracking-[0.08em] text-[#9AB38E]">
                                      Close friends only
                                    </span>
                                    <p className="font-display text-[14px] font-bold mt-0.5">
                                      Add a Friend
                                    </p>
                                    <p className="text-[10px] text-[#BEB6A7] leading-snug">
                                      Tap to show your live QR code or personal invite link.
                                    </p>
                                  </div>
                                  <span className="w-9 h-9 rounded-[12px] bg-[#9AB38E]/18 text-[#9AB38E] flex items-center justify-center shrink-0">
                                    <Nfc className="w-4.5 h-4.5" />
                                  </span>
                                </div>
                              )}
                            </button>

                            <div className="flex items-center gap-2 px-3 py-1.5 rounded-[12px] bg-[#24221E] border border-[#F2EDE3]/8 text-[10px] text-[#BEB6A7]">
                              <EyeOff className="w-3.5 h-3.5 text-[#9AB38E] shrink-0" />
                              <span>Only friends you share appear on profiles.</span>
                            </div>

                            {/* Inset Grouped Circle List */}
                            <div className="rounded-[18px] bg-[#24221E] border border-[#F2EDE3]/10 divide-y divide-[#F2EDE3]/8">
                              {[
                                { initials: 'ML', name: 'Maya Lin', mutual: '3 mutual friends', bg: 'bg-[#57704F]' },
                                { initials: 'ST', name: 'Sam Torres', mutual: '3 mutual friends', bg: 'bg-[#5F7480]' },
                                { initials: 'PK', name: 'Priya Kapoor', mutual: '2 mutual friends', bg: 'bg-[#8C6D53]' },
                                { initials: 'DR', name: 'Devon Reid', mutual: '2 mutual friends', bg: 'bg-[#9C6358]' },
                              ].map((f) => (
                                <div key={f.name} className="px-3 py-2 flex items-center gap-2.5">
                                  <span
                                    className={`w-7 h-7 rounded-full ${f.bg} text-[#FBF8F1] text-[10px] font-bold flex items-center justify-center shrink-0`}
                                  >
                                    {f.initials}
                                  </span>
                                  <div className="min-w-0">
                                    <p className="text-[11.5px] font-semibold truncate">{f.name}</p>
                                    <p className="text-[9.5px] text-[#9C9485]">{f.mutual}</p>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>

                          <MockupDock active="profile" />
                        </motion.div>
                      )}

                      {/* 2. FEED (Full-Screen Feed + Soft Subtitles + 3-Icon Dock) */}
                      {activeMockup === 'feed' && (
                        <motion.div
                          key="screen-feed"
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.18 }}
                          onClick={() => setFeedMuted((m) => !m)}
                          data-testid="mockup-feed-screen"
                          className="relative flex-1 flex flex-col justify-between cursor-pointer select-none"
                        >
                          <img
                            src="/landing/feed-cooking.jpg"
                            alt="Candid kitchen moment inside the bits feed"
                            className="absolute inset-0 w-full h-full object-cover"
                          />
                          <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/62 via-transparent to-black/84" />

                          {/* Top Floating Header: bits 1/4 + Daily Prompt Pill + Plus */}
                          <div className="relative z-10 pt-11 px-3.5 space-y-2.5">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="h-7 pl-2.5 pr-2 rounded-full bg-black/45 backdrop-blur-xl border border-white/15 inline-flex items-center gap-1.5">
                                <BitsWordmark fontSize={14} accentColor="#9AB38E" />
                                <span className="text-[9.5px] text-white/65 tabular-nums">1/4</span>
                              </span>
                              <span className="h-7 px-2.5 rounded-full bg-[#9AB38E] text-[#171C15] text-[10px] font-bold tabular-nums inline-flex items-center gap-1 shadow-sm">
                                <Camera className="w-3 h-3" />
                                07:42
                              </span>
                              <span className="w-7 h-7 rounded-full bg-[#F2EDE3] text-[#1B1A17] inline-flex items-center justify-center shadow-sm">
                                <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                              </span>
                            </div>

                            <div className="flex items-center gap-2">
                              <span className="w-7 h-7 rounded-full bg-[#57704F] text-[#FBF8F1] text-[10px] font-bold flex items-center justify-center ring-1 ring-white/30">
                                ML
                              </span>
                              <div className="leading-tight">
                                <p className="text-[12px] font-semibold">Maya Lin</p>
                                <p className="text-[10px] text-white/75">18m ago · 0:14</p>
                              </div>
                            </div>
                          </div>

                          {/* Interactive Tap-to-Mute Hint Pill */}
                          <div className="relative z-10 flex justify-center">
                            <span className="px-3 py-1 rounded-full bg-black/52 backdrop-blur-md border border-white/15 text-[10.5px] font-medium text-white/95 inline-flex items-center gap-1.5">
                              {feedMuted ? (
                                <>
                                  <VolumeX className="w-3 h-3 text-[#9AB38E]" />
                                  <span>Tap to unmute</span>
                                </>
                              ) : (
                                <>
                                  <Volume2 className="w-3 h-3 text-[#9AB38E]" />
                                  <span>Sound on · Hold to pause</span>
                                </>
                              )}
                            </span>
                          </div>

                          {/* Bottom: Soft Subtitles + Caption + Scrub + Comments + 3-Icon Dock */}
                          <div className="relative z-10 px-3.5 pb-3.5 space-y-2">
                            <div className="flex justify-center">
                              <p className="px-2.5 py-1 rounded-[9px] bg-[#161512]/42 backdrop-blur-md text-center text-[11px] leading-snug text-[#F5F1E9]/78">
                                simmered the broth for four hours and it actually worked
                              </p>
                            </div>

                            <p className="text-[11.5px] leading-snug text-white/95">
                              First homemade ramen broth from scratch.
                            </p>

                            <div className="flex items-center gap-2">
                              <span className="w-5 h-5 rounded-full bg-white/20 flex items-center justify-center">
                                <Pause className="w-2.5 h-2.5 fill-current" />
                              </span>
                              <div className="flex-1 h-1 rounded-full bg-white/30 overflow-hidden">
                                <div className="h-full w-[58%] rounded-full bg-white" />
                              </div>
                              <span className="w-5 h-5 rounded-full bg-white/20 flex items-center justify-center">
                                {feedMuted ? <VolumeX className="w-2.5 h-2.5" /> : <Volume2 className="w-2.5 h-2.5" />}
                              </span>
                            </div>

                            <div className="flex items-center justify-end">
                              <span className="h-7 px-3 rounded-full bg-white/18 backdrop-blur-md border border-white/20 text-[10.5px] font-semibold inline-flex items-center gap-1.5">
                                <MessageCircle className="w-3 h-3" />
                                3 comments
                              </span>
                            </div>

                            <MockupDock active="feed" />
                          </div>
                        </motion.div>
                      )}

                      {/* 3. ACTIVITY (Chronological Group-Chat Timeline) */}
                      {activeMockup === 'activity' && (
                        <motion.div
                          key="screen-activity"
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.18 }}
                          data-testid="mockup-activity-screen"
                          className="relative flex-1 bg-[#1B1A17] pt-11 px-3.5 pb-3.5 flex flex-col justify-between gap-2"
                        >
                          <div className="space-y-2.5">
                            <div className="flex items-center justify-between px-0.5">
                              <p className="font-display text-[17px] font-bold">Activity</p>
                              <span className="text-[10px] font-semibold text-[#9AB38E]">Circle chat</span>
                            </div>

                            <p className="text-center text-[9.5px] font-medium text-[#9C9485]">
                              Today · 6:14 PM
                            </p>

                            {/* Friend posted a bit (left side) */}
                            <div className="flex items-end gap-1.5">
                              <span className="w-6 h-6 rounded-full bg-[#57704F] text-[#FBF8F1] text-[9px] font-bold flex items-center justify-center shrink-0">
                                ML
                              </span>
                              <div className="rounded-[16px] rounded-bl-[5px] bg-[#24221E] border border-[#F2EDE3]/10 p-2 max-w-[78%] space-y-1">
                                <div className="flex items-center gap-2">
                                  <img
                                    src="/landing/feed-cooking.jpg"
                                    alt="Maya shared a video"
                                    className="w-9 h-11 rounded-[9px] object-cover shrink-0"
                                  />
                                  <div className="min-w-0">
                                    <p className="text-[10.5px] font-semibold">Maya shared a video</p>
                                    <p className="text-[9.5px] text-[#BEB6A7] truncate">
                                      First homemade ramen broth...
                                    </p>
                                  </div>
                                </div>
                              </div>
                            </div>

                            {/* Your own reply (right side) */}
                            <div className="flex flex-col items-end">
                              <span className="inline-flex items-center gap-1 text-[9px] text-[#9C9485] mb-0.5 pr-1">
                                <CornerDownRight className="w-2.5 h-2.5" />
                                Replied to Maya&apos;s bit
                              </span>
                              <div className="rounded-[16px] rounded-br-[5px] bg-[#9AB38E] text-[#171C15] px-3 py-1.5 max-w-[78%] text-[10.5px] font-medium">
                                Save me a bowl, on my way
                              </div>
                            </div>

                            {/* Friend replied (left side with quote header) */}
                            <div className="flex items-end gap-1.5">
                              <span className="w-6 h-6 rounded-full bg-[#5F7480] text-[#FBF8F1] text-[9px] font-bold flex items-center justify-center shrink-0">
                                ST
                              </span>
                              <div className="max-w-[78%]">
                                <span className="inline-flex items-center gap-1 text-[9px] text-[#9C9485] mb-0.5 pl-1">
                                  <CornerDownRight className="w-2.5 h-2.5" />
                                  Replied to you
                                </span>
                                <div className="rounded-[16px] rounded-bl-[5px] bg-[#24221E] border border-[#F2EDE3]/10 px-3 py-1.5 text-[10.5px] text-[#F2EDE3]">
                                  Bringing chili crisp too
                                </div>
                              </div>
                            </div>

                            {/* System pill */}
                            <div className="flex justify-center pt-0.5">
                              <span className="px-2.5 py-1 rounded-full bg-[#2F2C27] text-[9.5px] text-[#BEB6A7] inline-flex items-center gap-1">
                                <Clock className="w-2.5 h-2.5 text-[#9AB38E]" />
                                The Daily Prompt was here
                              </span>
                            </div>
                          </div>

                          <MockupDock active="activity" unread={false} />
                        </motion.div>
                      )}

                      {/* 4. DAILY PROMPT (Locked Gate <-> Live Answers with Concise Reply) */}
                      {activeMockup === 'prompt' && (
                        <motion.div
                          key="screen-prompt"
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.18 }}
                          onClick={() => setPromptUnlocked((u) => !u)}
                          className="relative flex-1 bg-[#1B1A17] flex flex-col justify-between cursor-pointer select-none overflow-hidden"
                        >
                          {promptUnlocked ? (
                            <>
                              <img
                                src="/landing/prompt-coffee.jpg"
                                alt="Sam's daily prompt photo"
                                className="absolute inset-0 w-full h-full object-cover"
                              />
                              <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/82 via-transparent to-black/80" />

                              <div className="relative z-10 pt-11 px-3.5 space-y-2">
                                <div className="flex items-center gap-1">
                                  <span className="h-[2.5px] flex-1 rounded-full bg-white" />
                                  <span className="h-[2.5px] flex-1 rounded-full bg-white/30" />
                                  <span className="h-[2.5px] flex-1 rounded-full bg-white/30" />
                                  <span className="h-[2.5px] flex-1 rounded-full bg-white/30" />
                                </div>

                                <div className="flex items-center gap-2">
                                  <span className="w-6 h-6 rounded-full bg-[#5F7480] text-[9px] font-bold flex items-center justify-center ring-1 ring-white/30">
                                    ST
                                  </span>
                                  <span className="text-[11.5px] font-semibold">Sam Torres</span>
                                  <span className="text-[10px] text-white/65">2m</span>
                                </div>

                                <div className="rounded-[16px] bg-black/50 backdrop-blur-xl border border-white/15 px-3 py-2 text-center">
                                  <p className="text-[8.5px] font-bold uppercase tracking-[0.1em] text-[#9AB38E]">
                                    Today&apos;s Prompt
                                  </p>
                                  <p className="font-display text-[14.5px] font-bold leading-snug mt-0.5">
                                    What is sitting right in front of you?
                                  </p>
                                </div>
                              </div>

                              <div className="relative z-10 px-3.5 pb-4 flex items-center justify-between gap-2">
                                <span className="text-[10px] text-white/75">Tap to see countdown</span>
                                <span className="h-8 px-3.5 rounded-full bg-[#9AB38E] text-[#171C15] text-[11px] font-bold inline-flex items-center gap-1.5 shadow-md">
                                  <Camera className="w-3.5 h-3.5" />
                                  Reply
                                </span>
                              </div>
                            </>
                          ) : (
                            <div className="flex-1 pt-12 px-4 pb-5 flex flex-col justify-between text-center">
                              <div className="flex justify-center">
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#9AB38E]/18 text-[#9AB38E] text-[10.5px] font-bold tabular-nums">
                                  <Clock className="w-3 h-3" />
                                  08:14 left
                                </span>
                              </div>

                              <div className="space-y-3 my-auto">
                                <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-[#9AB38E]">
                                  Today&apos;s Prompt
                                </p>
                                <h3 className="font-display text-[21px] font-bold leading-tight">
                                  What is sitting right in front of you?
                                </h3>
                                <p className="text-[11px] text-[#BEB6A7] leading-relaxed">
                                  4 friends answered. Snap a live photo or video before the 10 minutes end.
                                </p>
                                <div className="pt-1">
                                  <span className="w-full h-10 rounded-full bg-[#9AB38E] text-[#171C15] text-[12px] font-bold inline-flex items-center justify-center gap-1.5">
                                    <Camera className="w-3.5 h-3.5" />
                                    Answer now
                                  </span>
                                </div>
                              </div>

                              <p className="text-[10px] text-[#9C9485]">
                                Tap anywhere to view friends&apos; answers
                              </p>
                            </div>
                          )}
                        </motion.div>
                      )}

                      {/* 5. VOICE TALK (Morphing Play <-> Waveform + Caption) */}
                      {activeMockup === 'talk' && (
                        <motion.div
                          key="screen-talk"
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.18 }}
                          className="relative flex-1 bg-[#1B1A17] pt-11 px-3.5 pb-3.5 flex flex-col justify-between"
                        >
                          <div className="flex items-center gap-2">
                            <span className="w-8 h-8 rounded-full bg-[#8C6D53] text-[#FBF8F1] text-[10.5px] font-bold flex items-center justify-center">
                              PK
                            </span>
                            <div className="leading-tight">
                              <p className="text-[12px] font-semibold">Priya Kapoor</p>
                              <p className="text-[10px] text-[#9C9485]">32m ago · Voice Talk</p>
                            </div>
                          </div>

                          <div className="flex flex-col items-center gap-3.5 my-auto">
                            <button
                              type="button"
                              onClick={() => setTalkPlaying((p) => !p)}
                              aria-label={talkPlaying ? 'Pause voice talk' : 'Play voice talk'}
                              className={`transition-all duration-300 cursor-pointer flex items-center justify-center ${
                                talkPlaying
                                  ? 'w-full h-15 px-3.5 rounded-[20px] bg-[#24221E] border border-[#9AB38E]/45 gap-1'
                                  : 'w-22 h-22 rounded-full bg-[#9AB38E] text-[#171C15] shadow-[0_0_36px_rgba(154,179,142,0.28)]'
                              }`}
                            >
                              {talkPlaying ? (
                                WAVE_BARS.map((h, i) => (
                                  <span
                                    key={i}
                                    className="flex-1 rounded-full bg-[#9AB38E] transition-all"
                                    style={{
                                      height: `${Math.max(18, Math.round(h * 0.55))}%`,
                                      opacity: i < 11 ? 1 : 0.35,
                                    }}
                                  />
                                ))
                              ) : (
                                <Play className="w-8 h-8 fill-current translate-x-0.5" />
                              )}
                            </button>

                            <p className="text-[10.5px] font-semibold text-[#9AB38E]">
                              {talkPlaying ? '0:16 / 0:28 · Tap to pause' : 'Tap to listen'}
                            </p>

                            <p className="text-[12px] leading-relaxed text-[#BEB6A7] text-center px-2">
                              &ldquo;Quick thought on the way home: tacos by the park Friday before
                              the rain rolls in?&rdquo;
                            </p>
                          </div>

                          <div className="space-y-2">
                            <div className="flex items-center justify-end pt-2 border-t border-[#F2EDE3]/10">
                              <span className="h-7 px-3 rounded-full bg-[#2F2C27] text-[10.5px] font-semibold inline-flex items-center gap-1.5">
                                <MessageCircle className="w-3 h-3" />
                                4 comments
                              </span>
                            </div>
                            <MockupDock active="feed" />
                          </div>
                        </motion.div>
                      )}

                      {/* 6. VIDEO STUDIO (Multi-Clip + Append + Tracks | Light | Text Deck) */}
                      {activeMockup === 'studio' && (
                        <motion.div
                          key="screen-studio"
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.18 }}
                          className="relative flex-1 bg-[#1B1A17] pt-11 px-3 pb-3.5 flex flex-col justify-between gap-2"
                        >
                          <div className="flex items-center justify-between gap-1">
                            <div className="flex items-center gap-1">
                              <span className="px-2 py-0.5 rounded-full bg-white/10 text-[10px] font-semibold">
                                Back
                              </span>
                              <span className="w-5 h-5 rounded-full bg-white/10 inline-flex items-center justify-center text-white/75">
                                <Undo2 className="w-2.5 h-2.5" />
                              </span>
                              <span className="w-5 h-5 rounded-full bg-white/10 inline-flex items-center justify-center text-white/40">
                                <Redo2 className="w-2.5 h-2.5" />
                              </span>
                            </div>
                            <div className="flex items-center gap-1">
                              <span className="px-2 py-0.5 rounded-full bg-white/12 text-[10px] font-semibold">
                                Export
                              </span>
                              <span className="px-2.5 py-0.5 rounded-full bg-white text-[#141413] text-[10px] font-bold">
                                Publish
                              </span>
                            </div>
                          </div>

                          <div className="relative flex-1 min-h-0 rounded-[16px] overflow-hidden border border-white/12">
                            <img
                              src="/landing/feed-vinyl.jpg"
                              alt="Video Studio preview with text overlay"
                              className="w-full h-full object-cover"
                            />
                            <div className="absolute inset-x-4 top-[38%] flex justify-center">
                              <span className="px-2.5 py-1 rounded-[9px] bg-black/58 backdrop-blur-md text-[11.5px] font-display font-semibold">
                                Sunday records
                              </span>
                            </div>
                          </div>

                          <div className="grid grid-cols-3 p-0.5 rounded-[10px] bg-white/10 text-[9.5px] font-semibold">
                            <span className="py-1 rounded-[8px] bg-white text-[#141413] inline-flex items-center justify-center gap-1">
                              <Layers className="w-2.5 h-2.5" />
                              Tracks
                            </span>
                            <span className="py-1 text-white/70 inline-flex items-center justify-center gap-1">
                              <SunMedium className="w-2.5 h-2.5" />
                              Light
                            </span>
                            <span className="py-1 text-white/70 inline-flex items-center justify-center gap-1">
                              <Type className="w-2.5 h-2.5" />
                              Text
                            </span>
                          </div>

                          <div className="rounded-[15px] bg-[#24221E] border border-white/10 p-2 space-y-1.5">
                            <div className="flex items-center gap-1.5">
                              <span className="w-10 text-[9px] font-semibold text-white/75 truncate">Clip 1</span>
                              <div className="flex-1 h-5 rounded-[6px] bg-white/8 p-0.5 flex gap-0.5">
                                <div className="h-full w-[58%] rounded-[4px] bg-[#9AB38E] text-[#171C15] px-1.5 flex items-center text-[8.5px] font-bold">
                                  0:06
                                </div>
                                <div className="h-full w-[38%] rounded-[4px] bg-[#9AB38E]/75 text-[#171C15] px-1.5 flex items-center text-[8.5px] font-bold">
                                  Clip 2
                                </div>
                              </div>
                              <span className="w-5 h-5 rounded-full bg-white/12 inline-flex items-center justify-center text-white/85">
                                <Plus className="w-2.5 h-2.5" />
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <span className="w-10 text-[9px] font-semibold text-white/75 truncate">Voice</span>
                              <div className="flex-1 h-5 rounded-[6px] bg-white/8 p-0.5">
                                <div className="h-full w-[72%] rounded-[4px] bg-[#57704F]/55 px-1.5 flex items-center gap-0.5">
                                  {WAVE_BARS.slice(0, 12).map((h, i) => (
                                    <span
                                      key={i}
                                      className="flex-1 rounded-full bg-[#9AB38E]"
                                      style={{ height: `${Math.max(25, Math.round(h * 0.7))}%` }}
                                    />
                                  ))}
                                </div>
                              </div>
                              <span className="w-5 h-5 rounded-full bg-white/12 inline-flex items-center justify-center text-white/85">
                                <Plus className="w-2.5 h-2.5" />
                              </span>
                            </div>
                            <div className="pt-0.5 flex items-center justify-between gap-1.5 text-[9px] font-semibold">
                              <span className="flex-1 h-6 rounded-full bg-white/12 inline-flex items-center justify-center gap-1">
                                <Mic className="w-2.5 h-2.5 text-[#9AB38E]" />
                                Record Voiceover
                              </span>
                              <span className="h-6 px-2 rounded-full bg-white/12 inline-flex items-center justify-center gap-1">
                                <Plus className="w-2.5 h-2.5 text-[#9AB38E]" />
                                On top
                              </span>
                            </div>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ================================================================= */}
        {/* 2. THE IDEA: The Close-Friends Paradigm                           */}
        {/* ================================================================= */}
        <section id="circle" className="border-t border-[var(--separator)] bg-[var(--bg-card)]/55">
          <div className="mx-auto max-w-6xl px-5 sm:px-8 py-16 lg:py-22 space-y-10">
            <div className="max-w-2xl space-y-2.5">
              <p className="text-[12px] font-bold uppercase tracking-[0.09em] text-[var(--warm-accent)]">
                The Idea
              </p>
              <h2 className="font-display text-[30px] sm:text-[40px] font-bold leading-[1.12] tracking-[-0.03em]">
                The only way to follow someone is if you know them.
              </h2>
              <p className="text-[15.5px] sm:text-[17px] leading-relaxed text-[var(--label-secondary)]">
                When everyone in your feed is a real friend, sharing feels easy again. Drop in for
                the moments that actually happened today, see who is around, and get back to your
                day.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {[
                {
                  step: '01',
                  icon: QrCode,
                  title: 'Connect person to person',
                  body: 'Scan a friend\'s 10-second QR code across the table, or open a personal invite link they sent you directly.',
                },
                {
                  step: '02',
                  icon: Users,
                  title: 'Mutual circles, shared friends',
                  body: 'Accepting an invite adds you to each other\'s circle. Profiles show only the friends you already share.',
                },
                {
                  step: '03',
                  icon: Shield,
                  title: 'A feed with a finish line',
                  body: 'Every post comes straight from a friend\'s camera. Catch up on today\'s posts, reach the end, and put your phone down.',
                },
              ].map((card) => (
                <div key={card.title} className="ios-card rounded-[26px] p-6 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="w-10 h-10 rounded-[14px] bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center">
                      <card.icon className="w-5 h-5" />
                    </div>
                    <span className="font-mono text-[12px] font-bold text-[var(--label-tertiary)]">
                      {card.step}
                    </span>
                  </div>
                  <h3 className="font-display text-[19px] font-bold tracking-[-0.02em]">{card.title}</h3>
                  <p className="text-[14px] leading-relaxed text-[var(--label-secondary)]">{card.body}</p>
                </div>
              ))}
            </div>

            {/* Compact Circle Guarantees Strip */}
            <div className="ios-card rounded-[28px] p-5 sm:p-7 grid grid-cols-1 md:grid-cols-3 gap-4 items-center">
              <div className="flex items-center gap-3">
                <span className="w-10 h-10 rounded-[14px] bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center shrink-0">
                  <Link2 className="w-5 h-5" />
                </span>
                <div>
                  <p className="text-[13.5px] font-bold">Expiring invites</p>
                  <p className="text-[12.5px] text-[var(--label-secondary)]">
                    QR codes rotate every 10 seconds, and personal links can be closed anytime.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <span className="w-10 h-10 rounded-[14px] bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center shrink-0">
                  <EyeOff className="w-5 h-5" />
                </span>
                <div>
                  <p className="text-[13.5px] font-bold">Private friend lists</p>
                  <p className="text-[12.5px] text-[var(--label-secondary)]">
                    Friends outside your own circle stay invisible across profiles, replies, and @mentions.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <span className="w-10 h-10 rounded-[14px] bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center shrink-0">
                  <User className="w-5 h-5" />
                </span>
                <div>
                  <p className="text-[13.5px] font-bold">Living photo journals</p>
                  <p className="text-[12.5px] text-[var(--label-secondary)]">
                    Scroll through a friend&apos;s Bits and Talks on their profile, and keep your circle in one tab.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ================================================================= */}
        {/* 3. THE DAILY PROMPT SPOTLIGHT (Shared 10-Minute Daily Ritual)     */}
        {/* ================================================================= */}
        <section id="prompt" className="border-t border-[var(--separator)]">
          <div className="mx-auto max-w-6xl px-5 sm:px-8 py-16 lg:py-22">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
              <div className="lg:col-span-5 space-y-4">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] text-[11.5px] font-bold">
                  <Clock className="w-3.5 h-3.5" />
                  Daily Prompt
                </span>
                <h2 className="font-display text-[30px] sm:text-[40px] font-bold leading-[1.1] tracking-[-0.03em]">
                  Ten minutes. One question. Everyone at once.
                </h2>
                <p className="text-[15.5px] leading-relaxed text-[var(--label-secondary)]">
                  Once a day, your whole circle gets the same surprise ping with ten minutes on the
                  clock. Open the prompt, snap whatever is happening right then, and see what your
                  friends were up to at the exact same moment.
                </p>
                <ul className="space-y-2.5 text-[14px] text-[var(--label-secondary)] pt-1">
                  <li className="flex items-start gap-2">
                    <Check className="w-4 h-4 text-[var(--warm-accent)] shrink-0 mt-0.5" />
                    <span>The question reveals itself when you open the app.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check className="w-4 h-4 text-[var(--warm-accent)] shrink-0 mt-0.5" />
                    <span>Live photo or video only, kept separate from your profile.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check className="w-4 h-4 text-[var(--warm-accent)] shrink-0 mt-0.5" />
                    <span>Reply to a friend&apos;s answer with a quick snap before tomorrow wipes the slate.</span>
                  </li>
                </ul>
              </div>

              {/* Prompt Question Banner + 4 Candid Friend Shots */}
              <div className="lg:col-span-7 space-y-3.5">
                <div className="ios-card rounded-[22px] px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-[10.5px] font-bold uppercase tracking-[0.09em] text-[var(--warm-accent)]">
                      Today&apos;s Prompt
                    </p>
                    <p className="font-display text-[17px] sm:text-[19px] font-bold tracking-[-0.02em]">
                      What is sitting right in front of you?
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] text-[11.5px] font-bold tabular-nums">
                    <Camera className="w-3.5 h-3.5" />
                    10 min window
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-3.5 sm:gap-4">
                  {[
                    { img: '/landing/prompt-coffee.jpg', name: 'Sam', time: '2m after ping' },
                    { img: '/landing/prompt-walk.jpg', name: 'Priya', time: '4m after ping' },
                    { img: '/landing/prompt-dog.jpg', name: 'Devon', time: '6m after ping' },
                    { img: '/landing/prompt-desk.jpg', name: 'Maya', time: '8m after ping' },
                  ].map((shot) => (
                    <div
                      key={shot.name}
                      className="relative aspect-[4/3] rounded-[22px] overflow-hidden border border-[var(--separator)] shadow-md bg-[#1B1A17] text-white"
                    >
                      <img
                        src={shot.img}
                        alt={`${shot.name} daily prompt photo`}
                        className="w-full h-full object-cover"
                      />
                      <div className="absolute inset-x-0 bottom-0 p-3 bg-gradient-to-t from-black/80 to-transparent flex items-end justify-between">
                        <span className="text-[12.5px] font-bold">{shot.name}</span>
                        <span className="text-[10.5px] text-white/80">{shot.time}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ================================================================= */}
        {/* 4. EVERYDAY LIFE: Slices of Your Day, Casual & Unscripted         */}
        {/* ================================================================= */}
        <section id="features" className="border-t border-[var(--separator)] bg-[var(--bg-card)]/40">
          <div className="mx-auto max-w-6xl px-5 sm:px-8 py-16 lg:py-22 space-y-16">
            <div className="max-w-2xl space-y-2.5">
              <p className="text-[12px] font-bold uppercase tracking-[0.09em] text-[var(--warm-accent)]">
                Everyday Life
              </p>
              <h2 className="font-display text-[30px] sm:text-[40px] font-bold leading-[1.12] tracking-[-0.03em]">
                Small slices of your day, straight from your pocket.
              </h2>
              <p className="text-[15.5px] sm:text-[17px] leading-relaxed text-[var(--label-secondary)]">
                Dinner on the stove, a funny thought on the walk home, an inside joke turned into a
                GIF, or a weekend clip put together on the couch. Everything stays casual when it is
                just for your people.
              </p>
            </div>

            {/* Feature Row 1: Daily Feed, Quiet Captions & Inside-Joke Replies */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
              <div className="lg:col-span-5 space-y-4">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] text-[11.5px] font-bold">
                  <Play className="w-3.5 h-3.5 fill-current" />
                  Daily Feed &amp; Replies
                </span>
                <h3 className="font-display text-[26px] sm:text-[32px] font-bold leading-[1.15] tracking-[-0.025em]">
                  Real clips, quiet captions, and inside jokes in the replies.
                </h3>
                <p className="text-[15px] leading-relaxed text-[var(--label-secondary)]">
                  Videos play full-screen with soft captions ready whenever you are watching
                  silently. Tap to toggle sound, hold to pause, or jump into the replies with a
                  voice note, a video reply, or a GIF clipped straight from a friend&apos;s video.
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  {['Live camera', 'Auto captions', 'Video replies', 'Friend GIFs'].map((chip) => (
                    <span
                      key={chip}
                      className="px-3 py-1 rounded-full bg-[var(--bg-secondary)] text-[12px] font-semibold text-[var(--label-primary)]"
                    >
                      {chip}
                    </span>
                  ))}
                </div>
              </div>

              {/* Dual Phone Screenshot Visual */}
              <div className="lg:col-span-7 grid grid-cols-2 gap-4 sm:gap-6">
                <div className="rounded-[28px] bg-[#24221E] p-2 shadow-xl ring-1 ring-[#F2EDE3]/10">
                  <div className="relative aspect-[9/15] rounded-[22px] overflow-hidden bg-[#1B1A17] text-[#F2EDE3]">
                    <img
                      src="/landing/feed-vinyl.jpg"
                      alt="Video post with tactile scrub bar in bits"
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-gradient-to-b from-black/52 via-transparent to-black/82" />
                    <div className="absolute top-3 left-3 right-3 flex items-center gap-2">
                      <span className="w-7 h-7 rounded-full bg-[#5F7480] text-[10px] font-bold flex items-center justify-center">
                        ST
                      </span>
                      <div className="leading-tight">
                        <p className="text-[11.5px] font-semibold">Sam Torres</p>
                        <p className="text-[10px] text-white/75">24m ago · 0:18</p>
                      </div>
                    </div>
                    <div className="absolute bottom-3 inset-x-3 space-y-2">
                      <div className="flex justify-center">
                        <p className="px-2 py-0.5 rounded-[8px] bg-[#161512]/42 backdrop-blur-md text-[10px] text-[#F5F1E9]/80 text-center">
                          found this pressing at the flea market
                        </p>
                      </div>
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-black/55 backdrop-blur-md border border-white/15 text-[10px] font-medium">
                        <CornerDownRight className="w-3 h-3 text-[#9AB38E]" />
                        Video reply to Maya
                      </span>
                      <div className="h-1.5 rounded-full bg-white/25 overflow-hidden">
                        <div className="h-full w-2/3 rounded-full bg-[#9AB38E]" />
                      </div>
                    </div>
                  </div>
                </div>

                <div className="rounded-[28px] bg-[#24221E] p-2 shadow-xl ring-1 ring-[#F2EDE3]/10 translate-y-4">
                  <div className="relative aspect-[9/15] rounded-[22px] overflow-hidden bg-[#1B1A17] text-[#F2EDE3]">
                    <img
                      src="/landing/feed-cooking.jpg"
                      alt="Hold to pause view in the bits feed"
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-gradient-to-b from-black/55 via-transparent to-black/78" />
                    <div className="absolute top-3 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded-full bg-black/60 backdrop-blur-md border border-white/15 text-[10px] font-semibold inline-flex items-center gap-1">
                      <Pause className="w-2.5 h-2.5 fill-current" />
                      Paused
                    </div>
                    <div className="absolute bottom-3 inset-x-3 space-y-2">
                      <p className="text-[11px] text-white/90 leading-snug">
                        Sunday night ramen broth finally hit the spot.
                      </p>
                      <div className="flex items-center justify-end text-[10px] font-semibold">
                        <span className="px-2.5 py-1 rounded-full bg-white/15 inline-flex items-center gap-1">
                          <MessageCircle className="w-3 h-3" />3 comments
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Feature Row 2: Circle Chat + Voice Notes & Quick Phone Edits */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="ios-card rounded-[28px] p-6 sm:p-8 space-y-4 flex flex-col justify-between">
                <div className="space-y-3">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] text-[11.5px] font-bold">
                    <Bell className="w-3.5 h-3.5" />
                    Activity &amp; Voice Talk
                  </span>
                  <h3 className="font-display text-[24px] font-bold tracking-[-0.025em]">
                    Follow along like a group chat, or drop a quick voice note.
                  </h3>
                  <p className="text-[14.5px] leading-relaxed text-[var(--label-secondary)]">
                    Swipe left from your feed to watch your circle&apos;s posts and replies unfold
                    in order like a thread. When you have more to say than a text, record a
                    60-second voice note with captions underneath.
                  </p>
                </div>

                {/* Mini Activity Chat Preview Card */}
                <div className="rounded-[20px] bg-[var(--bg-secondary)] p-4 space-y-2.5 text-[12.5px]">
                  <div className="flex items-start gap-2">
                    <span className="w-7 h-7 rounded-full bg-[#57704F] text-[#FBF8F1] text-[10px] font-bold flex items-center justify-center shrink-0">
                      ML
                    </span>
                    <div className="rounded-[15px] rounded-bl-[4px] bg-[var(--bg-card)] px-3 py-2 border border-[var(--separator)]">
                      <p className="font-semibold text-[12px]">Maya Lin</p>
                      <p className="text-[var(--label-secondary)]">Count me in for Friday! Bringing @sam too.</p>
                    </div>
                  </div>
                  <div className="flex flex-col items-end">
                    <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--label-tertiary)] mb-0.5 pr-1">
                      <CornerDownRight className="w-3 h-3" />
                      Replied to Maya
                    </span>
                    <div className="rounded-[15px] rounded-br-[4px] bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] px-3 py-2 font-medium">
                      See you at 6:30 by the park!
                    </div>
                  </div>
                </div>
              </div>

              <div className="ios-card rounded-[28px] p-6 sm:p-8 space-y-4 flex flex-col justify-between">
                <div className="space-y-3">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] text-[11.5px] font-bold">
                    <Film className="w-3.5 h-3.5" />
                    Video Studio
                  </span>
                  <h3 className="font-display text-[24px] font-bold tracking-[-0.025em]">
                    Quick edits for the clips worth keeping.
                  </h3>
                  <p className="text-[14.5px] leading-relaxed text-[var(--label-secondary)]">
                    Stitch a few moments from your weekend together, trim the edges, layer a photo
                    or second clip on top, record a voiceover as it plays, and tweak the lighting
                    before you share.
                  </p>
                </div>

                {/* Mini Timeline Visual */}
                <div className="rounded-[20px] bg-[var(--bg-secondary)] p-4 space-y-2">
                  <div className="flex items-center justify-between text-[11.5px] font-semibold text-[var(--label-secondary)]">
                    <span>Right inside bits</span>
                    <span className="text-[var(--warm-accent)]">Post or save to camera roll</span>
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <div className="h-6 rounded-[8px] bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] px-2.5 flex items-center text-[11px] font-bold w-[54%]">
                        Clip 1 (trimmed)
                      </div>
                      <div className="h-6 rounded-[8px] bg-[var(--warm-accent)]/75 text-[var(--warm-accent-fg)] px-2.5 flex items-center text-[11px] font-bold w-[34%]">
                        Clip 2
                      </div>
                    </div>
                    <div className="h-6 rounded-[8px] bg-[var(--bg-card)] border border-[var(--separator)] px-2.5 flex items-center text-[11px] font-semibold w-[68%]">
                      Text Overlay + Brightness &amp; Contrast
                    </div>
                    <div className="h-6 rounded-[8px] bg-[var(--warm-tint)] text-[var(--warm-accent)] px-2.5 flex items-center text-[11px] font-semibold w-[74%]">
                      Voiceover Track
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ================================================================= */}
        {/* 5. PRIVACY BENTO                                                  */}
        {/* ================================================================= */}
        <section id="privacy" className="border-t border-[var(--separator)]">
          <div className="mx-auto max-w-6xl px-5 sm:px-8 py-16 lg:py-22 space-y-10">
            <div className="max-w-xl space-y-2.5">
              <p className="text-[12px] font-bold uppercase tracking-[0.09em] text-[var(--warm-accent)]">
                Privacy
              </p>
              <h2 className="font-display text-[30px] sm:text-[40px] font-bold leading-[1.12] tracking-[-0.03em]">
                Kept strictly inside your circle.
              </h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                {
                  icon: KeyRound,
                  title: 'Handle & password only',
                  text: 'Sign up with just a handle and password, and keep a one-time Recovery Code in Notes.',
                },
                {
                  icon: Shield,
                  title: 'Circle-locked media',
                  text: 'Every photo, video, and voice note is accessible strictly to your mutual friends.',
                },
                {
                  icon: BellOff,
                  title: 'Quiet notifications',
                  text: 'Pings for replies, @mentions, video replies, new friends, and the Daily Prompt.',
                },
                {
                  icon: Lock,
                  title: 'Delete means gone',
                  text: 'Remove a post, comment, or your account and its files and text are wiped right away.',
                },
              ].map((item) => (
                <div key={item.title} className="ios-card rounded-[24px] p-5 space-y-2.5">
                  <div className="w-9 h-9 rounded-[12px] bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center">
                    <item.icon className="w-4.5 h-4.5" />
                  </div>
                  <h3 className="font-display text-[16.5px] font-bold">{item.title}</h3>
                  <p className="text-[13.5px] leading-relaxed text-[var(--label-secondary)]">{item.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ================================================================= */}
        {/* 6. HOW TO GET BITS ON YOUR PHONE (Auto-Detected iPhone / Android) */}
        {/* ================================================================= */}
        <section id="install" className="border-t border-[var(--separator)] bg-[var(--bg-card)]/40">
          <div className="mx-auto max-w-4xl px-5 sm:px-8 py-16 lg:py-24 space-y-8">
            <div className="text-center space-y-2.5 max-w-xl mx-auto">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] text-[12px] font-bold">
                <Smartphone className="w-3.5 h-3.5" />
                Mobile Web App
              </span>
              <h2 className="font-display text-[30px] sm:text-[38px] font-bold tracking-[-0.03em]">
                Add bits to your Home Screen
              </h2>
              <p className="text-[15px] text-[var(--label-secondary)] leading-relaxed">
                Run bits full-screen with instant camera capture and push notifications.
              </p>
            </div>

            {/* Live Device Detection Banner */}
            <div
              data-testid="install-device-banner"
              className="ios-card rounded-[22px] p-4 sm:p-5 border border-[var(--warm-accent)]/35 bg-[var(--warm-tint)] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3"
            >
              <div className="flex items-start gap-3">
                <span className="w-10 h-10 rounded-[14px] bg-[var(--bg-card)] text-[var(--warm-accent)] flex items-center justify-center shrink-0 shadow-2xs">
                  {device === 'desktop' ? (
                    <Laptop className="w-5 h-5" />
                  ) : (
                    <Smartphone className="w-5 h-5" />
                  )}
                </span>
                <div className="space-y-0.5">
                  <p className="text-[14px] font-bold text-[var(--label-primary)]">
                    {installed
                      ? 'Already installed on your Home Screen'
                      : device === 'ios'
                        ? 'Detected: iPhone'
                        : device === 'android'
                          ? 'Detected: Android phone'
                          : 'Viewing on a computer'}
                  </p>
                  <p className="text-[13px] text-[var(--label-secondary)] leading-snug">
                    {installed
                      ? 'You are running bits as a full-screen web app. Sign in below whenever you are ready.'
                      : device === 'ios'
                        ? 'Follow the Safari steps highlighted below to add bits to your Home Screen and enable iOS notifications.'
                        : device === 'android'
                          ? 'Follow the Chrome steps highlighted below to install bits to your Home Screen and enable notifications.'
                          : 'bits is built strictly for phones. Open this page in Safari on iPhone or Chrome on Android, then follow the steps below.'}
                  </p>
                </div>
              </div>
              <span className="shrink-0 px-3 py-1 rounded-full bg-[var(--bg-card)] text-[var(--warm-accent)] text-[11.5px] font-bold border border-[var(--warm-accent)]/25">
                {installed
                  ? 'Ready'
                  : device === 'ios'
                    ? 'iPhone guide'
                    : device === 'android'
                      ? 'Android guide'
                      : 'Phone required'}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* iPhone (Safari) Card */}
              <div
                data-testid="install-card-ios"
                data-detected={device === 'ios' ? 'true' : 'false'}
                className={`ios-card rounded-[24px] p-6 space-y-4 border transition-colors ${
                  device === 'ios'
                    ? 'order-first border-[var(--warm-accent)]/55 bg-[var(--warm-tint)] shadow-md'
                    : 'border-[var(--separator)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 font-display font-bold text-[17px] text-[var(--label-primary)]">
                    <span className="w-9 h-9 rounded-[12px] bg-[var(--bg-card)] text-[var(--warm-accent)] flex items-center justify-center shadow-2xs">
                      <Share className="w-4.5 h-4.5" />
                    </span>
                    <span>iPhone (Safari)</span>
                  </div>
                  {device === 'ios' && (
                    <span className="px-2.5 py-0.5 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[11px] font-bold">
                      Your device
                    </span>
                  )}
                </div>
                <ol className="space-y-2.5 text-[13.5px] text-[var(--label-secondary)] leading-relaxed">
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-[var(--bg-card)] border border-[var(--separator)] text-[11px] font-bold text-[var(--label-primary)] flex items-center justify-center shrink-0 mt-0.5">
                      1
                    </span>
                    <span>
                      Open <strong>bits</strong> in <strong>Safari</strong> (iOS requires Safari for
                      Home Screen web apps and notifications).
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-[var(--bg-card)] border border-[var(--separator)] text-[11px] font-bold text-[var(--label-primary)] flex items-center justify-center shrink-0 mt-0.5">
                      2
                    </span>
                    <span>
                      Tap the <Share className="inline w-3.5 h-3.5 text-[var(--warm-accent)] -mt-0.5" />{' '}
                      <strong>Share</strong> button at the bottom of Safari.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-[var(--bg-card)] border border-[var(--separator)] text-[11px] font-bold text-[var(--label-primary)] flex items-center justify-center shrink-0 mt-0.5">
                      3
                    </span>
                    <span>
                      Scroll down, tap <PlusSquare className="inline w-3.5 h-3.5 text-[var(--warm-accent)] -mt-0.5" />{' '}
                      <strong>Add to Home Screen</strong>, then open <strong>bits</strong> from your
                      Home Screen.
                    </span>
                  </li>
                </ol>
              </div>

              {/* Android (Chrome) Card */}
              <div
                data-testid="install-card-android"
                data-detected={device === 'android' ? 'true' : 'false'}
                className={`ios-card rounded-[24px] p-6 space-y-4 border transition-colors ${
                  device === 'android'
                    ? 'order-first border-[var(--warm-accent)]/55 bg-[var(--warm-tint)] shadow-md'
                    : 'border-[var(--separator)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 font-display font-bold text-[17px] text-[var(--label-primary)]">
                    <span className="w-9 h-9 rounded-[12px] bg-[var(--bg-card)] text-[var(--warm-accent)] flex items-center justify-center shadow-2xs">
                      <Download className="w-4.5 h-4.5" />
                    </span>
                    <span>Android (Chrome)</span>
                  </div>
                  {device === 'android' && (
                    <span className="px-2.5 py-0.5 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[11px] font-bold">
                      Your device
                    </span>
                  )}
                </div>
                <ol className="space-y-2.5 text-[13.5px] text-[var(--label-secondary)] leading-relaxed">
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-[var(--bg-card)] border border-[var(--separator)] text-[11px] font-bold text-[var(--label-primary)] flex items-center justify-center shrink-0 mt-0.5">
                      1
                    </span>
                    <span>
                      Open <strong>bits</strong> in <strong>Chrome</strong> on your Android phone.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-[var(--bg-card)] border border-[var(--separator)] text-[11px] font-bold text-[var(--label-primary)] flex items-center justify-center shrink-0 mt-0.5">
                      2
                    </span>
                    <span>
                      Tap Chrome&apos;s menu button (
                      <MoreVertical className="inline w-3.5 h-3.5 text-[var(--warm-accent)] -mt-0.5" />
                      ) in the top right corner.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-[var(--bg-card)] border border-[var(--separator)] text-[11px] font-bold text-[var(--label-primary)] flex items-center justify-center shrink-0 mt-0.5">
                      3
                    </span>
                    <span>
                      Tap <strong>Install app</strong> (or <strong>Add to Home screen</strong>),
                      then launch <strong>bits</strong> from your Home Screen.
                    </span>
                  </li>
                </ol>
              </div>
            </div>

            {/* Final CTA Banner */}
            <div className="ios-card rounded-[30px] p-7 sm:p-10 text-center space-y-5">
              <div className="flex justify-center">
                <BitsWordmark fontSize={36} accentColor={accentColor} />
              </div>
              <p className="text-[15px] text-[var(--label-secondary)] max-w-md mx-auto">
                Ready to check in with the friends you actually know?
              </p>

              <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
                {signedIn ? (
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.97 }}
                    onClick={onOpenApp ?? onSignIn}
                    className="w-full sm:w-auto h-12 px-8 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[15px] font-bold inline-flex items-center justify-center gap-2 cursor-pointer shadow-md"
                  >
                    <span>Open bits</span>
                    <ArrowRight className="w-4 h-4" />
                  </motion.button>
                ) : canCreateAccount ? (
                  <>
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.97 }}
                      onClick={onGetStarted}
                      className="w-full sm:w-auto h-12 px-8 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[15px] font-bold inline-flex items-center justify-center gap-2 cursor-pointer shadow-md"
                    >
                      <span>Join bits</span>
                      <ArrowRight className="w-4 h-4" />
                    </motion.button>
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.97 }}
                      onClick={onSignIn}
                      className="w-full sm:w-auto h-12 px-7 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[14.5px] font-semibold cursor-pointer"
                    >
                      Sign In
                    </motion.button>
                  </>
                ) : (
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.97 }}
                    onClick={onSignIn}
                    className="w-full sm:w-auto h-12 px-8 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[15px] font-bold inline-flex items-center justify-center gap-2 cursor-pointer shadow-md"
                  >
                    <span>Sign In to bits</span>
                    <ArrowRight className="w-4 h-4" />
                  </motion.button>
                )}
              </div>

              {!signedIn && !canCreateAccount && (
                <p className="text-[12.5px] text-[var(--label-tertiary)]">
                  Need an invite? Scan a friend&apos;s QR code or ask for their link.
                </p>
              )}
            </div>
          </div>
        </section>
      </main>

      {/* Minimal Footer */}
      <footer className="border-t border-[var(--separator)] py-8 px-5 sm:px-8 safe-bottom">
        <div className="mx-auto max-w-6xl flex flex-col sm:flex-row items-center justify-between gap-3 text-[12.5px] text-[var(--label-tertiary)]">
          <div className="flex items-center gap-3">
            <BitsWordmark fontSize={18} accentColor={accentColor} />
            <span>Only people you actually know.</span>
          </div>
          <span>Close friends · Mutual invites · Mobile web app</span>
        </div>
      </footer>
    </div>
  );
};
