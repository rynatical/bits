# Bits — Initial Product Brief

**Source:** Voice Memo (`New Recording 103.m4a`)  
**Date:** December 19, 2026  
**North Star:** *A supplement to daily life — not an app that tries to steal hours of your life.*

---

## 1. Core Philosophy & Positioning

- **Locally hosted, high-trust social:** A small, self-/locally hosted social app strictly for people you know in real life and actually trust — closer to a shared Snapchat Story or group "global chat" than a public feed.
- **Anti-casual sharing:** Not something you hand out casually (*"oh, do you have an Insta?"*). Keeping the circle inherently tight prevents endless scrolling and solves a lot of social media's usual problems automatically.
- **"Steal the best, cut the rest":** Pull the best mechanics from apps we love while deliberately stripping away vanity metrics and bloat.

---

## 2. In-Person Onboarding & Trust Graph (NFC)

- **Face-to-face connections only:** You can only follow/connect with people you actually meet in person.
- **NFC-only exchange:** Connections happen by tapping phones via **NFC** (must work across **iPhone and Android**).
- **Ephemeral, non-shareable invites:**
  - The NFC tap shouldn't simply hand over a permanent URL to a profile.
  - Connection tokens/links must be **non-textable**, **non-permanent**, and **non-screenshot-able** so invites cannot be forwarded remotely.
- **Frictionless install flow:** Tapping phones routes cleanly to a web page that makes installing and joining effortless if the other person doesn't have Bits yet.

---

## 3. Content Formats, Constraints & Aesthetic

- **Daily photo cadence:** Borrow BeReal's **one-photo-a-day** mechanic (plus photo uploads).
- **Short video posts:** Videos capped at **30 seconds** (considered 15s, landed on 30s).
- **Y2K / low-res aesthetic (design + engineering win):** Deliberately lean into a trendy, low-resolution / "grody" Y2K visual aesthetic. It gives the app distinct character while keeping bitrates, storage, and network requests minimal for locally hosted infrastructure.

---

## 4. Responses & Interaction Model

- **Comments:** Keep lightweight feedback/commenting — sharing feedback matters when everyone in your feed is someone you actually know.
- **Audio responses:** Voice replies — personal, lightweight, and easy to serve.
- **GIF reactions:** Giphy / GIF reactions (tentative).
- **Video responses (evolved design):**
  - Initially considered short 10-second → 5-second video replies, then flagged that nested reply trees could become infinite and complex to maintain.
  - **Revised direction:** Make a video response a full 30-second ("full-fat") post on the responder's own account rather than a nested video comment tree.
- **No Likes:** Explicitly rejected likes and vanity counters.

---

## 5. Privacy, Ownership & Identity

- **Anti-leak viewing:** Viewers **cannot screenshot or download** content posted by people they follow to reshare elsewhere.
- **Full creator ownership:** You **can** screenshot, download, and export your own content and data from your own account.
- **Minimal identity / auth:** Prefer **not** tying accounts to an email address — unless tying to email ends up being significantly easier to build and manage.

---

## 6. Explicit Non-Goals (Rejected Features)

- **No Likes** (vanity metrics).
- **No Geolocation / Maps** (redundant with existing apps, not useful, doesn't fit Bits).
- **No "Close Friends" lists / partitioning** (defeats the purpose — the entire app is already strictly your trusted close friends).
- **No remote, textable, or permanent invite links.**

---

## 7. Open Questions & Next Things to Nail Down

1. **"Action items" (interrupted thought around ~7:25):** Noted *"I really, really, really like the idea of having action items"* right before pausing at the gas station — revisit what this entails (e.g., real-life hangout/RSVP actions attached to posts, or personal project next steps).
2. **Usage limits vs. natural friction:** Whether hard daily posting/viewing limits are still needed if the in-person NFC graph naturally keeps the circle small and finite.
3. **iOS ↔ Android NFC feasibility:** Because iOS restricts raw peer-to-peer NFC card emulation, design a concrete cross-platform proximity handshake (e.g., short-lived signed token over NFC/BLE/App Clip or Nearby Interaction + fallback).
4. **Distribution vs. screenshot blocking:** Native mobile apps offer much stronger screenshot/capture protection than a browser/PWA, which ties directly into the NFC-to-website install flow.
5. **Auth trade-off:** Decide whether email-less auth (device keys, passkeys, or invite-seeded tokens) is worth the lift over email-based sign-in.
