<script setup lang="ts">
// Shown above the navbar on the /next/ docs (DOCS_CHANNEL=next): they
// describe a prerelease, installed with the `next` dist-tag.
import { useData } from 'vitepress';

const { theme } = useData();
</script>

<template>
  <div v-if="theme.channel === 'next'" class="next-banner" role="note">
    Docs for the <strong>next release</strong>, a prerelease. Install it with
    <code>npm i @meghjs/cli@next</code>.
    <a :href="theme.latestUrl">Docs for the latest release →</a>
  </div>
</template>

<style scoped>
.next-banner {
  position: fixed;
  top: 0;
  right: 0;
  left: 0;
  z-index: var(--vp-z-index-layout-top);
  height: var(--vp-layout-top-height);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5em;
  padding: 0 16px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 13px;
  color: var(--vp-c-warning-1);
  background: var(--vp-c-warning-soft);
  border-bottom: 1px solid var(--vp-c-divider);
}
.next-banner code {
  font-size: 12px;
}
.next-banner a {
  font-weight: 500;
  color: var(--vp-c-brand-1);
}
@media (max-width: 640px) {
  .next-banner code {
    display: none;
  }
}
</style>
