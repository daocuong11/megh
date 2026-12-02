<script setup lang="ts">
// Shown above the navbar on the /next/ docs (DOCS_CHANNEL=next): they
// describe a prerelease, installed with the `next` dist-tag.
import { useData } from 'vitepress';

const { theme } = useData();
</script>

<template>
  <div v-if="theme.channel === 'next'" class="next-banner" role="note">
    <!-- One inline line of text: flex is only used to centre it. -->
    <p class="text wide">
      Docs for the <strong>next release</strong> (prerelease)<span class="install">.
      Install it with <code>npm i @meghjs/cli@next</code></span>.
      <a :href="theme.latestUrl">Latest release docs →</a>
    </p>
    <p class="text narrow">
      <strong>Next release</strong> (prerelease) ·
      <a :href="theme.latestUrl">Latest docs →</a>
    </p>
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
  padding: 0 16px;
  font-size: 13px;
  color: var(--vp-c-warning-1);
  background: var(--vp-c-warning-soft);
  border-bottom: 1px solid var(--vp-c-divider);
}
.text {
  margin: 0;
  max-width: 100%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  line-height: var(--vp-layout-top-height);
}
.text code {
  font-size: 12px;
}
.text a {
  margin-left: 0.25em;
  font-weight: 500;
  color: var(--vp-c-brand-1);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.narrow {
  display: none;
}
/* Tablets: drop the install command. Phones: a short line, so the link fits. */
@media (max-width: 959px) {
  .install {
    display: none;
  }
}
@media (max-width: 559px) {
  .wide {
    display: none;
  }
  .narrow {
    display: block;
  }
}
</style>
