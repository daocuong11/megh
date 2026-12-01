<script setup lang="ts">
import Layout from '../Layout.vue';

defineProps<{ framework: string }>();
</script>

<template>
  <Layout>
    <h1>Hello from {{ framework }}</h1>
    <p>
      This page came from <code>Results.Inertia('Home', ...)</code>. Use the links above:
      the browser does not reload, Inertia fetches the next page as JSON.
      Hello live change.
    </p>
  </Layout>
</template>
