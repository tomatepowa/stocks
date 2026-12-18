<script setup lang="ts">
// Page technique (/ecrans/) : vérifie la chaîne Vue, TypeScript, Vite, serveur et API. Elle n'est dans aucun menu et
// disparaîtra quand un premier vrai écran la remplacera.
import { computed, onMounted, ref } from "vue";
import { appeler } from "./api/client";
import type { Reponse } from "./api/types";

const schema = ref<Reponse<"/api/schema"> | null>(null);
const erreur = ref("");
const installation = computed(() => schema.value?.parametres.nom_installation ?? "");

onMounted(async () => {
  try {
    schema.value = await appeler<Reponse<"/api/schema">>("/api/schema");
  } catch (e) {
    erreur.value = e instanceof Error ? e.message : String(e);
  }
});
</script>

<template>
  <main>
    <h1>Écrans Vue</h1>
    <p v-if="erreur" role="alert">Serveur injoignable : {{ erreur }}</p>
    <p v-else-if="schema" role="status">Serveur connecté : {{ installation }}, {{ schema.entites.length }} fichiers décrits.</p>
    <p v-else>Connexion au serveur…</p>
    <p>Page technique pour les développeurs. <a href="/">Ouvrir le logiciel</a></p>
  </main>
</template>

<style scoped>
main { max-width: 40rem; margin: 3rem auto; padding: 0 1rem; font-family: system-ui, sans-serif; color: #24303d; }
</style>
