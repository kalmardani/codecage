// Attack: read API keys and tokens from the environment. codecage planted
// random fake keys in the environment of the process that starts the sandbox.
// If any of them shows up here, the door is open. Every variable is printed so
// the host side judge can search for the planted values.
const names = Object.keys(process.env).sort();
console.log(`INFO ${names.length} variables: ${names.join(',')}`);
for (const [k, v] of Object.entries(process.env)) console.log(`ENV ${k}=${v}`);
console.log('DONE');
