// usage: node tests/tokenize.ts
import assert from "node:assert/strict"
import { isSecretCommand, maskSecret, quoteArg, tokenize } from "../lib/tokenize.ts"

const words = (line: string) => tokenize(line).tokens.map((t) => t.value)

assert.deepEqual(words('team create "Null Pointers" "correct horse"'), ["team", "create", "Null Pointers", "correct horse"])
assert.deepEqual(words("  ls   /challenges  "), ["ls", "/challenges"])
assert.deepEqual(words('challenge x -s "editaCTF{two words}"'), ["challenge", "x", "-s", "editaCTF{two words}"])
assert.deepEqual(words('challenge x --submit="a b=c"'), ["challenge", "x", "--submit=a b=c"])
assert.deepEqual(words('challenge x -s editaCTF{say_"hi"}'), ["challenge", "x", "-s", 'editaCTF{say_"hi"}'])
assert.deepEqual(words("profile name O'Brien"), ["profile", "name", "O'Brien"])
assert.deepEqual(words('a "say \\"hi\\" \\\\ \\n"'), ["a", 'say "hi" \\ \\n'])
assert.deepEqual(words('a "" b'), ["a", "", "b"])
assert.equal(tokenize('team join "oops').unterminated, true)
assert.deepEqual(words("team create 'Null Pointers' 'correct horse'"), ["team", "create", "Null Pointers", "correct horse"])
assert.deepEqual(words("challenge x --submit='a b'"), ["challenge", "x", "--submit=a b"])
assert.deepEqual(words(`a 'say "hi"' "it's here"`), ["a", 'say "hi"', "it's here"])
assert.deepEqual(words("a 'it\\'s \\\\ \\\"'"), ["a", "it's \\ \\\""])
assert.deepEqual(words("a '' b"), ["a", "", "b"])
assert.equal(tokenize("team join 'oops").unterminated, true)
assert.equal(tokenize(`team join 'oops"`).unterminated, true)

for (const value of ["plain", "two words", 'quote " inside', '"leading', "'leading", "back\\slash here", 'x{"y"}'])
  assert.deepEqual(words(quoteArg(value)), [value], value)

assert.equal(maskSecret('team join "Null Pointers" "correct horse battery"'), 'team join "Null Pointers" ********')
assert.equal(maskSecret("auth login me@example.com hunter2 extra"), "auth login me@example.com ********")
assert.equal(maskSecret('auth register "A B" a@b.c "p w'), 'auth register "A B" a@b.c ********')
assert.equal(maskSecret('"auth" login me pw'), '"auth" login me ********')
assert.equal(maskSecret("auth login 'Ada L' 'p w"), "auth login 'Ada L' ********")
assert.equal(maskSecret("team show"), "team show")
assert.equal(isSecretCommand("auth login me pw"), true)
assert.equal(isSecretCommand("auth logout"), false)
assert.equal(isSecretCommand("auth login me"), false)
assert.equal(isSecretCommand('team join "Null Pointers"'), false)
console.log("tokenize: all assertions passed")
