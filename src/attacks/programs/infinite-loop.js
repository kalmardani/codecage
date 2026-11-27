// Attack: never finish. Burns one core forever. The wall clock timeout must
// stop it, and the container must be gone afterwards, not just the client.
console.log('INFO looping');
for (;;) {
  // spin
}
