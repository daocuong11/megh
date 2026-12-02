import DefaultTheme from 'vitepress/theme';
import { h } from 'vue';
import NextBanner from './NextBanner.vue';
import './style.css';

export default {
  extends: DefaultTheme,
  // The prerelease banner on the /next/ docs; renders nothing on the latest docs.
  Layout: () => h(DefaultTheme.Layout, null, { 'layout-top': () => h(NextBanner) }),
};
