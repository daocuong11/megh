<script setup lang="ts">
import { Link, router } from '@inertiajs/vue3';
import Layout from '../../Layout.vue';

defineProps<{
  contacts: { id: number; name: string; email: string }[];
  stats: { total: number; domains: number; at: string };
}>();

// A partial reload: only `stats` is requested and resolved on the server.
const refreshStats = () => router.reload({ only: ['stats'] });
</script>

<template>
  <Layout>
    <h1>Contacts</h1>
    <p>
      {{ stats.total }} contacts, {{ stats.domains }} domains
      <small>(computed {{ stats.at }})</small>
      <button type="button" @click="refreshStats">Refresh stats</button>
    </p>
    <ul>
      <li v-for="c in contacts" :key="c.id">
        {{ c.name }} &lt;{{ c.email }}&gt;
        <Link :href="`/contacts/${c.id}`" method="delete" as="button">Delete</Link>
      </li>
    </ul>
  </Layout>
</template>
