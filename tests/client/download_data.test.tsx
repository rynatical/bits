// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import { installServer, server, talk, wait } from './appServer.ts';

beforeAll(() => {
  vi.useFakeTimers();
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  vi.useRealTimers();
  MotionGlobalConfig.skipAnimations = false;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('says what is in the downloaded file, and what is not', async () => {
  window.localStorage.clear();
  installServer();
  server.posts = [talk('p2', 'From Kim'), talk('p1', 'My own', { authorId: 'sam', isOwnPost: true })];
  const files: Blob[] = [];
  URL.createObjectURL = vi.fn((file: Blob) => `blob:${files.push(file)}`) as never;
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

  render(<App />);
  await wait(3000);
  fireEvent.click(screen.getByRole('button', { name: /^Profile/ }));
  await wait(400);
  fireEvent.click(screen.getByRole('button', { name: 'Download' }));
  await wait(400);

  expect(screen.getByText("Downloaded your account and 1 post. Photos and videos aren't in the file.")).toBeInTheDocument();
  const file = JSON.parse(await files[0].text());
  expect(file).toMatchObject({ account: { handle: 'sam' }, circle: [{ handle: 'kim' }], yourPosts: [{ text: 'My own' }] });
  expect(file.yourPosts).toHaveLength(1);
});
