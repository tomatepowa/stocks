<script setup lang="ts">
// Page technique (/ecrans/) : vérifie la chaîne Vue, TypeScript, Vite, serveur et API. Elle n'est dans aucun menu et
// disparaîtra quand un premier vrai écran la remplacera.
import { computed, onMounted, ref } from "vue";
import { appeler, ErreurApi } from "./api/client";
import { identifier, moi } from "./api/session";
import type { Reponse } from "./api/types";

const schema = ref<Reponse<"/api/schema"> | null>(null);
const erreur = ref("");
const horsSession = ref(false);
const installation = computed(() => schema.value?.parametres.nom_installation ?? "");

onMounted(async () => {
  try {
    await identifier();
    schema.value = await appeler<Reponse<"/api/schema">>("/api/schema");
  } catch (e) {
    horsSession.value = e instanceof ErreurApi && e.statut === 401;
    erreur.value = e instanceof Error ? e.message : String(e);
  }
});
</script>

<template>
  <main>
    <h1>Écrans Vue</h1>
    <p v-if="horsSession" role="alert">{{ erreur }} : <a href="/">page de connexion</a></p>
    <p v-else-if="erreur" role="alert">{{ erreur }}</p>
    <p v-else-if="schema" role="status">Serveur connecté : {{ installation }}, {{ schema.entites.length }} fichiers décrits ; {{ moi?.identifiant }}, {{ moi?.droits.length }} droits.</p>
    <p v-else>Connexion au serveur…</p>
    <p>Page technique pour les développeurs. <a href="/">Ouvrir le logiciel</a></p>
  </main>
</template>

<style scoped>
main { max-width: 40rem; margin: 3rem auto; padding: 0 1rem; font-family: system-ui, sans-serif; color: #24303d; }
</style>
