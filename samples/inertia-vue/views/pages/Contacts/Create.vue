<script setup lang="ts">
import { useForm } from '@inertiajs/vue3';
import Layout from '../../Layout.vue';

const form = useForm({ name: '', email: '' });
const submit = () => form.post('/contacts');
</script>

<template>
  <Layout>
    <h1>Add contact</h1>
    <form @submit.prevent="submit" novalidate>
      <label>
        Name
        <input v-model="form.name" autocomplete="name" />
      </label>
      <p v-if="form.errors.name" class="error">{{ form.errors.name }}</p>
      <label>
        Email
        <input v-model="form.email" type="email" autocomplete="email" />
      </label>
      <p v-if="form.errors.email" class="error">{{ form.errors.email }}</p>
      <button :disabled="form.processing">Save</button>
    </form>
  </Layout>
</template>
