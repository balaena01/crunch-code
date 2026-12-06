// What a route file returns when none of its paths matched (Issue #8): route() in server/index.js then goes on to the
// blocks after it, as it did when those paths were still written inside route(). Any other value is the answer.
export const NEXT = Symbol('next');
