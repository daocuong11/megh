<script setup lang="ts">
import { computed } from 'vue';
import { Link, usePage } from '@inertiajs/vue3';

const page = usePage<{ appName: string; flash: { success: string | null } }>();
const flash = computed(() => page.props.flash?.success);
</script>

<template>
  <nav>
    <strong style="color: #fff">{{ page.props.appName }}</strong>
    <Link href="/">Home</Link>
    <Link href="/contacts">Contacts</Link>
    <Link href="/contacts/create">Add contact</Link>
  </nav>
  <main>
    <p v-if="flash" class="flash">{{ flash }}</p>
    <slot />
  </main>
</template>
