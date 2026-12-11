export function renderGreeting(greeting, options) {
  return options.json === true ? JSON.stringify({ greeting }) : greeting;
}
