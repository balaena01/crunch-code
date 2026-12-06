// Adds the methods of other classes to a class, so that one big class can live in several files (Issue #8; the server's
// copy of web/js/mixin.js): each part is a class whose methods are written as they were, and mixin(Target, PartA, PartB)
// copies them onto Target.prototype. Getters, setters and async methods are copied as they are (their property
// descriptors). A name Target has already, or that an earlier part brought, is refused with an error: nothing is
// overwritten. Static members and the constructor are not copied.
export function mixin(Target, ...Sources) {
  for (const Source of Sources) {
    for (const name of Object.getOwnPropertyNames(Source.prototype)) {
      if (name === 'constructor') continue;
      if (Object.prototype.hasOwnProperty.call(Target.prototype, name)) throw new Error(`mixin: ${Target.name} has ${name} already (from ${Source.name})`);
      Object.defineProperty(Target.prototype, name, Object.getOwnPropertyDescriptor(Source.prototype, name));
    }
  }
  return Target;
}
