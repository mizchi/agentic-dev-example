export function formatGreeting(greeting, options) {
  return options.upper === true ? greeting.toUpperCase() : greeting;
}
