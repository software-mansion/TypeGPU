"""
Runs the runtime functions of a captured artifact without JavaScript: the artifact is JSON, the
functions in it are interpreted, and the GPU is a mock that logs the calls it gets, in the format
of `test/utils/mockGpu.ts`.

    python3 host.py artifact.json [name of the function to call, `main` by default]

Prints JSON: `{ "result": ..., "log": [...] }`. Anything the host doesn't know is an error that
names it, when it loads if it's a global. Never a guess.

JS values are: `UNDEFINED`, `None` for null, bool, float for numbers, int for BigInts, str of
UTF-16 code units, and the classes below.
"""

import base64
import inspect
import json
import math
import struct
import sys
from collections import deque

sys.setrecursionlimit(20000)


class Unsupported(Exception):
    """Something this host doesn't do. Not an error of the program, so programs can't catch it"""


class Undefined:
    def __repr__(self):
        return "undefined"

    def __bool__(self):
        return False


UNDEFINED = Undefined()
HOLE = object()  # An element an array doesn't have
TDZ = object()  # A variable that isn't there yet


class Throw(Exception):
    def __init__(self, value):
        super().__init__(value)
        self.value = value


class Accessor:
    def __init__(self):
        self.get = None
        self.set = None


class Obj:
    """A plain object. Integer keys go first, whenever they were added"""

    def __init__(self, props=None, kind="Object"):
        self.props = dict(props or {})
        self.kind = kind
        self.frozen = False

    def keys(self):
        ints = sorted((k for k in self.props if is_index(k)), key=int)
        return ints + [k for k in self.props if not is_index(k)]


class Arr:
    def __init__(self, items=None):
        self.items = list(items or [])
        self.frozen = False

    def values(self):
        return [UNDEFINED if item is HOLE else item for item in self.items]


class Vector(Arr):
    def __init__(self, kind, items):
        self.kind = kind
        self.element = "b" if kind[4] == "<" else kind[4]
        size = int(kind[3])
        if len(items) > 1 and len(items) != size:
            throw("Error", f"'{kind}' constructor called with invalid number of arguments.")
        if len(items) != size:
            items = (items or [0.0]) * size
        super().__init__([cast(self.element, item) for item in items])


class Typed(Arr):
    CASTS = {
        "Float32Array": lambda v: to_f32(to_number(v)),
        "Float64Array": lambda v: to_number(v),
        "Uint32Array": lambda v: float(to_uint32(v)),
        "Int32Array": lambda v: float(to_int32(v)),
        "Uint16Array": lambda v: float(to_uint32(v) & 0xFFFF),
        "Uint8Array": lambda v: float(to_uint32(v) & 0xFF),
    }
    FORMATS = {
        "Float32Array": "f",
        "Float64Array": "d",
        "Uint32Array": "I",
        "Int32Array": "i",
        "Uint16Array": "H",
        "Uint8Array": "B",
    }

    def __init__(self, kind, items):
        if kind not in self.CASTS:
            raise Unsupported(kind)
        self.kind = kind
        super().__init__([self.CASTS[kind](item) for item in items])

    def bytes(self):
        code = self.FORMATS[self.kind]
        items = self.items if code in "fd" else [int(item) for item in self.items]
        return struct.pack(f"<{len(items)}{code}", *items)


class JsMap:
    def __init__(self, entries=()):
        self.entries = {}
        for key, value in entries:
            self.entries[same_value_key(key)] = (key, value)


class JsSet:
    def __init__(self, items=()):
        self.entries = {same_value_key(item): (item, item) for item in items}


class Fn:
    """A function of the host. `call(this, args)` may be a coroutine"""

    def __init__(self, call, name="", props=None):
        self.call = call
        self.name = name
        self.props = props or {}


class Host:
    """An object of the host, with its members in `js`"""

    js = {}


# --- Conversions


def is_index(key):
    return isinstance(key, str) and key.isdigit() and (key == "0" or key[0] != "0")


def is_number(value):
    return isinstance(value, float)


def is_big(value):
    return isinstance(value, int) and not isinstance(value, bool)


def is_callable(value):
    return isinstance(value, Fn)


def same_value_key(value):
    """What makes keys of maps the same: 0 is -0, and NaN is NaN"""
    if isinstance(value, bool) or value is None or value is UNDEFINED:
        return (type(value).__name__, value if isinstance(value, bool) else None)
    if is_number(value):
        return ("number", "nan" if math.isnan(value) else value + 0.0)
    if isinstance(value, (str, int)):
        return (type(value).__name__, value)
    return ("object", id(value))


def units(text):
    """UTF-16 code units, one per character, which is what JS indexes text by"""
    if all(ord(char) < 0x10000 for char in text):
        return text
    data = text.encode("utf-16-le", "surrogatepass")
    return "".join(chr(unit) for (unit,) in struct.iter_unpack("<H", data))


def code_points(text):
    joined = text.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "surrogatepass")
    return [units(char) for char in joined]


def number_to_string(value, radix=10):
    if math.isnan(value):
        return "NaN"
    if math.isinf(value):
        return "Infinity" if value > 0 else "-Infinity"
    if value == 0:
        return "0"
    sign = "-" if value < 0 else ""
    value = abs(value)
    if radix != 10:
        if value != int(value):
            raise Unsupported("fractions in another radix")
        digits = ""
        rest = int(value)
        while rest:
            rest, digit = divmod(rest, radix)
            digits = "0123456789abcdefghijklmnopqrstuvwxyz"[digit] + digits
        return sign + digits
    # Python finds the same shortest digits, and writes them in another way
    mantissa, _, exponent = f"{value!r}".partition("e")
    whole, _, fraction = mantissa.partition(".")
    fraction = "" if fraction == "0" else fraction
    digits = (whole + fraction).lstrip("0")
    point = len(whole) + int(exponent or 0)
    if whole == "0":
        point -= 1 + len(fraction) - len(fraction.lstrip("0"))
    digits = digits.rstrip("0")
    count = len(digits)
    if count <= point <= 21:
        return sign + digits + "0" * (point - count)
    if 0 < point <= 21:
        return sign + digits[:point] + "." + digits[point:]
    if -6 < point <= 0:
        return sign + "0." + "0" * -point + digits
    power = point - 1
    shown = digits[0] + ("." + digits[1:] if count > 1 else "")
    return f"{sign}{shown}e{'+' if power > 0 else '-'}{abs(power)}"


def to_primitive(value):
    if isinstance(value, Vector):
        return f"{value.kind}({join(value, ', ')})"
    if isinstance(value, Arr):
        return join(value, ",")
    if isinstance(value, Obj):
        if value.kind == "Object":
            for name in ("valueOf", "toString"):
                if name in value.props:
                    raise Unsupported(f"objects with their own {name}()")
            return "[object Object]"
        return f"{value.props['name']}: {value.props['message']}"
    if isinstance(value, (JsMap, JsSet, Fn, Host, Promise)):
        raise Unsupported(f"{type(value).__name__} as text or a number")
    return value


def join(array, separator):
    return separator.join(
        "" if item is None or item is UNDEFINED else to_string(item) for item in array.values()
    )


def to_string(value):
    if isinstance(value, str):
        return value
    if value is UNDEFINED:
        return "undefined"
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if is_number(value):
        return number_to_string(value)
    if is_big(value):
        return str(value)
    return to_string(to_primitive(value))


def to_number(value):
    if is_number(value):
        return value
    if value is UNDEFINED:
        return math.nan
    if value is None:
        return 0.0
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return 0.0
        for prefix, base in (("0x", 16), ("0o", 8), ("0b", 2)):
            if text.lower().startswith(prefix):
                try:
                    return float(int(text[2:], base))
                except ValueError:
                    return math.nan
        if text in ("Infinity", "+Infinity", "-Infinity"):
            return -math.inf if text[0] == "-" else math.inf
        # Python takes more than JS does: `nan`, `inf` and `1_000`
        if not all(char in "0123456789+-.eE" for char in text):
            return math.nan
        try:
            return float(text)
        except ValueError:
            return math.nan
    if is_big(value):
        throw("TypeError", "Cannot convert a BigInt value to a number")
    return to_number(to_primitive(value))


def truthy(value):
    if value is None or value is UNDEFINED or value is False:
        return False
    if is_number(value):
        return not (value == 0 or math.isnan(value))
    if is_big(value):
        return value != 0
    return value != "" if isinstance(value, str) else True


def to_int32(value):
    unsigned = to_uint32(value)
    return unsigned - 2**32 if unsigned >= 2**31 else unsigned


def to_uint32(value):
    number = to_number(value)
    return 0 if math.isnan(number) or math.isinf(number) else int(number) % 2**32


def to_f32(value):
    if math.isnan(value) or math.isinf(value):
        return value
    try:
        return struct.unpack("<f", struct.pack("<f", value))[0]
    except OverflowError:
        return math.copysign(math.inf, value)


def to_f16(value):
    try:
        return struct.unpack("<e", struct.pack("<e", to_f32(value)))[0]
    except OverflowError:
        return math.copysign(math.inf, value)


def cast(element, value):
    """As calling TypeGPU's schema of a scalar"""
    if element == "b":
        return truthy(value)
    number = 0.0 if value is UNDEFINED else to_number(value)
    if math.isnan(number) or math.isinf(number):
        throw("Error", f"Cannot convert value '{number_to_string(number)}' to a scalar")
    if element == "u":
        if number == int(number):
            return float(int(number) % 2**32)
        return float(min(max(int(number), 0), 0xFFFFFFFF))
    if element == "i":
        return float(to_int32(number))
    return to_f16(number) if element == "h" else to_f32(number)


def throw(kind, message):
    raise Throw(make_error(kind, message))


def make_error(kind, message):
    return Obj({"name": kind, "message": units(message)}, kind)


def type_of(value):
    if value is UNDEFINED:
        return "undefined"
    if isinstance(value, bool):
        return "boolean"
    if is_number(value):
        return "number"
    if is_big(value):
        return "bigint"
    if isinstance(value, str):
        return "string"
    return "function" if is_callable(value) else "object"


# --- Operators


def strict_equal(a, b):
    if type_of(a) != type_of(b):
        return False
    if a is None or b is None or isinstance(a, bool):
        return a is b
    return a == b if isinstance(a, (float, int, str)) else a is b


def loose_equal(a, b):
    nothing = (None, UNDEFINED)
    if any(a is x for x in nothing) or any(b is x for x in nothing):
        return any(a is x for x in nothing) and any(b is x for x in nothing)
    if type_of(a) == type_of(b):
        return strict_equal(a, b)
    if type_of(a) == "object" or type_of(b) == "object":
        return loose_equal(to_primitive(a), to_primitive(b))
    if is_big(a) or is_big(b):
        raise Unsupported("BigInts compared with ==")
    return to_number(a) == to_number(b)


def js_mod(a, b):
    if math.isnan(a) or math.isnan(b) or math.isinf(a) or b == 0:
        return math.nan
    return a if math.isinf(b) else math.fmod(a, b)


def js_div(a, b):
    if b == 0:
        if a == 0 or math.isnan(a):
            return math.nan
        return math.copysign(math.inf, math.copysign(1, a) * math.copysign(1, b))
    return a / b


def js_pow(a, b):
    if math.isnan(b) or (abs(a) == 1 and math.isinf(b)):
        return math.nan
    try:
        return math.pow(a, b)
    except OverflowError:
        return -math.inf if a < 0 and js_mod(b, 2.0) != 0 else math.inf
    except ValueError:
        return math.copysign(math.inf, a) if a == 0 and js_mod(b, 2.0) in (1, -1) else (
            math.inf if a == 0 else math.nan
        )


def compare(a, b, op):
    a, b = to_primitive(a), to_primitive(b)
    if not (isinstance(a, str) and isinstance(b, str)):
        a = a if is_big(a) else to_number(a)
        b = b if is_big(b) else to_number(b)
    return {"<": a < b, "<=": a <= b, ">": a > b, ">=": a >= b}[op]


INT32_OPS = {
    "|": lambda a, b: float(to_int32(a) | to_int32(b)),
    "&": lambda a, b: float(to_int32(a) & to_int32(b)),
    "^": lambda a, b: float(to_int32(a) ^ to_int32(b)),
    "<<": lambda a, b: float(to_int32(float(to_int32(a) << (to_uint32(b) & 31)))),
    ">>": lambda a, b: float(to_int32(a) >> (to_uint32(b) & 31)),
    ">>>": lambda a, b: float(to_uint32(a) >> (to_uint32(b) & 31)),
}
NUMBER_OPS = {
    "-": lambda a, b: a - b,
    "*": lambda a, b: math.nan if {abs(a), abs(b)} == {0.0, math.inf} else a * b,
    "/": js_div,
    "%": js_mod,
    "**": js_pow,
}


def big_div(a, b):
    if b == 0:
        throw("RangeError", "Division by zero")
    return abs(a) // abs(b) * (1 if (a < 0) == (b < 0) else -1)


BIG_OPS = {
    "+": lambda a, b: a + b,
    "-": lambda a, b: a - b,
    "*": lambda a, b: a * b,
    "**": lambda a, b: a**b,
    "/": big_div,
    "%": lambda a, b: a - b * big_div(a, b),
    "|": lambda a, b: a | b,
    "&": lambda a, b: a & b,
    "^": lambda a, b: a ^ b,
    "<<": lambda a, b: a << b if b >= 0 else a >> -b,
    ">>": lambda a, b: a >> b if b >= 0 else a << -b,
}


def binary(op, a, b):
    if op == "===":
        return strict_equal(a, b)
    if op == "!==":
        return not strict_equal(a, b)
    if op == "==":
        return loose_equal(a, b)
    if op == "!=":
        return not loose_equal(a, b)
    if op in ("<", "<=", ">", ">="):
        return compare(a, b, op)
    if op == "in":
        return has_property(b, a)
    if op == "instanceof":
        return instance_of(a, b)
    a, b = to_primitive(a), to_primitive(b)
    if op == "+" and (isinstance(a, str) or isinstance(b, str)):
        return to_string(a) + to_string(b)
    if is_big(a) or is_big(b):
        if not (is_big(a) and is_big(b)):
            throw("TypeError", "Cannot mix BigInt and other types, use explicit conversions")
        if op not in BIG_OPS:
            throw("TypeError", "BigInts have no unsigned right shift, use >> instead")
        return BIG_OPS[op](a, b)
    if op in INT32_OPS:
        return INT32_OPS[op](a, b)
    a, b = to_number(a), to_number(b)
    return a + b if op == "+" else NUMBER_OPS[op](a, b)


def instance_of(value, constructor):
    name = constructor.name if is_callable(constructor) else None
    if name in ERRORS:
        return isinstance(value, Obj) and (
            value.kind == name or (name == "Error" and value.kind in ERRORS)
        )
    kinds = {"Array": Arr, "Map": JsMap, "Set": JsSet, "Promise": Promise}
    if name not in kinds:
        raise Unsupported(f"instanceof {name}")
    return isinstance(value, kinds[name]) and not isinstance(value, Typed)


# --- Properties


def property_key(key):
    if is_number(key):
        return number_to_string(key)
    return key if isinstance(key, str) else to_string(key)


COMPONENTS = {name: i for names in ("xyzw", "rgba") for i, name in enumerate(names)}


def swizzle_of(vector, key):
    indices = [COMPONENTS.get(char, 9) for char in key]
    same_set = all(char in "xyzw" for char in key) or all(char in "rgba" for char in key)
    valid = 0 < len(key) <= 4 and same_set and max(indices) < len(vector.items)
    return indices if valid else None


async def get(value, key):
    """`value[key]`"""
    if value is UNDEFINED or value is None:
        name = property_key(key)
        throw("TypeError", f"Cannot read properties of {to_string(value)} (reading '{name}')")
    if isinstance(value, Arr) and is_number(key) and key == int(key) and key >= 0:
        # Arrays have no elements on their prototype, so what isn't there is undefined
        found = value.items[int(key)] if key < len(value.items) else HOLE
        return UNDEFINED if found is HOLE else found
    key = property_key(key)
    if isinstance(value, Obj):
        found = value.props.get(key, UNDEFINED)
        if isinstance(found, Accessor):
            return await call(found.get, value, []) if found.get else UNDEFINED
        if found is UNDEFINED and key not in value.props and key in OBJECT_MEMBERS:
            raise Unsupported(f"{key} of an object")
        return found
    if isinstance(value, Arr):
        if key == "length":
            return float(len(value.items))
        if is_index(key):
            return await get(value, float(key))
        if isinstance(value, Vector):
            if key == "kind":
                return value.kind
            if key in VECTOR_OPS:
                return Fn(lambda this, args: vector_op(this, args[0], key), key)
            indices = swizzle_of(value, key)
            if indices:
                items = [value.items[i] for i in indices]
                kind = "<bool>" if value.element == "b" else value.element
                return items[0] if len(key) == 1 else Vector(f"vec{len(key)}{kind}", items)
        return method("Array", ARRAY_METHODS, key)
    if isinstance(value, str):
        if key == "length":
            return float(len(value))
        if is_index(key):
            return value[int(key)] if int(key) < len(value) else UNDEFINED
        return method("String", STRING_METHODS, key)
    if isinstance(value, (JsMap, JsSet)):
        if key == "size":
            return float(len(value.entries))
        return method("Map or Set", COLLECTION_METHODS, key)
    if isinstance(value, Promise):
        return method("Promise", PROMISE_METHODS, key)
    if is_number(value):
        return method("Number", NUMBER_METHODS, key)
    if isinstance(value, Host):
        if key in value.js:
            member = value.js[key]
            return member(value) if isinstance(member, Getter) else method_of(member, key)
        raise Unsupported(f"{type(value).__name__}.{key}")
    if is_callable(value):
        if key in value.props:
            return value.props[key]
        raise Unsupported(f"{value.name or 'a function'}.{key}")
    raise Unsupported(f"{key} of a {type_of(value)}")


class Getter:
    def __init__(self, read):
        self.read = read

    def __call__(self, value):
        return self.read(value)


def method_of(function, name):
    return Fn(lambda this, args: function(this, *args), name)


def method(owner, table, name):
    if name not in table:
        raise Unsupported(f"{owner}.prototype.{name}")
    return Fn(lambda this, args: table[name](this, *args), name)


async def put(target, key, value):
    if target is UNDEFINED or target is None:
        throw("TypeError", f"Cannot set properties of {to_string(target)}")
    if getattr(target, "frozen", False):
        throw("TypeError", f"Cannot assign to read only property '{property_key(key)}' of object")
    if isinstance(target, Arr):
        name = property_key(key)
        if is_index(name):
            index = int(name)
            if isinstance(target, Vector):
                value = cast(target.element, value)
            elif isinstance(target, Typed):
                value = target.CASTS[target.kind](value)
            if index >= len(target.items):
                if isinstance(target, (Vector, Typed)):
                    return
                target.items += [HOLE] * (index + 1 - len(target.items))
            target.items[index] = value
            return
        if isinstance(target, Vector):
            indices = swizzle_of(target, name)
            if indices and len(set(indices)) == len(indices):
                values = [value] if len(indices) == 1 else list(value.items)
                for index, item in zip(indices, values):
                    target.items[index] = cast(target.element, item)
                return
        elif name == "length" and not isinstance(target, Typed):
            size = int(value)
            target.items = target.items[:size] + [HOLE] * (size - len(target.items))
            return
        raise Unsupported(f"setting '{name}' of an array")
    if isinstance(target, Obj):
        key = property_key(key)
        current = target.props.get(key)
        if isinstance(current, Accessor):
            if not current.set:
                throw("TypeError", f"Cannot set property {key} which has only a getter")
            await call(current.set, target, [value])
            return
        target.props[key] = value
        return
    raise Unsupported(f"setting properties of a {type(target).__name__}")


OBJECT_MEMBERS = {"toString", "valueOf", "hasOwnProperty", "constructor", "__proto__"}


def has_property(target, key):
    key = property_key(key)
    if isinstance(target, Arr):
        if is_index(key):
            return int(key) < len(target.items) and target.items[int(key)] is not HOLE
        raise Unsupported(f"'{key}' in an array")
    if isinstance(target, Obj):
        if key in OBJECT_MEMBERS and key not in target.props:
            raise Unsupported(f"'{key}' in an object")
        return key in target.props
    raise Unsupported(f"'in' of a {type(target).__name__}")


def iterate(value):
    if isinstance(value, Arr):
        return value.values()
    if isinstance(value, str):
        return code_points(value)
    if isinstance(value, JsMap):
        return [Arr(entry) for entry in value.entries.values()]
    if isinstance(value, JsSet):
        return [item for item, _ in value.entries.values()]
    throw("TypeError", f"{type_of(value)} is not iterable")


async def call(function, this, args):
    if not is_callable(function):
        throw("TypeError", f"{type_of(function)} is not a function")
    result = function.call(this, args)
    # Not anything that can be awaited: a promise is a value, which only `await` in the IR waits for
    return await result if inspect.iscoroutine(result) else result


# --- Promises

jobs = deque()


class Promise:
    def __init__(self):
        self.state = "pending"
        self.value = UNDEFINED
        self.reactions = []

    def settle(self, state, value):
        if self.state == "pending":
            self.state, self.value = state, value
            for reaction in self.reactions:
                self.schedule(reaction)

    def schedule(self, reaction):
        jobs.append(lambda: reaction[self.state == "rejected"](self.value))

    def resolve(self, value):
        if isinstance(value, Promise):
            # Another promise is asked in a job of its own, which is seen in the order of things
            jobs.append(lambda: value.react(self.resolve, self.reject))
        else:
            self.settle("fulfilled", value)

    def reject(self, value):
        self.settle("rejected", value)

    def react(self, done, failed):
        if self.state == "pending":
            self.reactions.append((done, failed))
        else:
            self.schedule((done, failed))

    def __await__(self):
        return (yield self)


def promise_of(value):
    if isinstance(value, Promise):
        return value
    promise = Promise()
    promise.resolve(value)
    return promise


def start(coroutine):
    """Runs a coroutine up to its first await, and the rest as promises settle"""
    promise = Promise()

    def step(resume, value):
        try:
            awaited = resume(value)
        except StopIteration as done:
            promise.resolve(done.value)
        except Throw as error:
            promise.reject(error.value)
        else:
            awaited.react(
                lambda result: step(coroutine.send, result),
                lambda error: step(coroutine.throw, Throw(error)),
            )

    step(coroutine.send, None)
    return promise


def run_sync(coroutine):
    """Runs a coroutine that never awaits a promise"""
    try:
        coroutine.send(None)
    except StopIteration as done:
        return done.value
    raise Unsupported("await in a function that isn't async")


def promise_then(this, done=UNDEFINED, failed=UNDEFINED):
    result = Promise()

    def handler(function, otherwise):
        def handle(value):
            if not is_callable(function):
                otherwise(value)
                return
            try:
                result.resolve(run_sync(call(function, UNDEFINED, [value])))
            except Throw as error:
                result.reject(error.value)

        return handle

    this.react(handler(done, result.resolve), handler(failed, result.reject))
    return result


def promise_finally(this, function):
    async def after(_, args):
        await_result = promise_of(await call(function, UNDEFINED, []))
        return promise_then(await_result, Fn(lambda *_: args[0]))

    async def after_error(_, args):
        def rethrow(*_):
            raise Throw(args[0])

        return promise_then(promise_of(await call(function, UNDEFINED, [])), Fn(rethrow))

    return promise_then(this, Fn(after), Fn(after_error))


def promise_all(_, items):
    result = Promise()
    items = [promise_of(item) for item in iterate(items)]
    values = [UNDEFINED] * len(items)
    left = [len(items)]

    def finish(index):
        def done(_, args):
            values[index] = args[0]
            left[0] -= 1
            if not left[0]:
                result.resolve(Arr(values))

        return Fn(done)

    def fail(_, args):
        result.reject(args[0])

    if not items:
        result.resolve(Arr())
    for index, item in enumerate(items):
        promise_then(item, finish(index), Fn(fail))
    return result


PROMISE_METHODS = {
    "then": promise_then,
    "catch": lambda this, failed: promise_then(this, UNDEFINED, failed),
    "finally": promise_finally,
}

# --- What the language comes with


def integer(value, default=0):
    if value is UNDEFINED:
        return default
    number = to_number(value)
    if math.isnan(number):
        return 0
    return int(max(min(number, 2**53), -(2**53)))


def bounds(size, start_at, end):
    first, last = integer(start_at), integer(end, size)
    first = max(size + first, 0) if first < 0 else min(first, size)
    last = max(size + last, 0) if last < 0 else min(last, size)
    return first, last


def mutable(function):
    def checked(this, *args):
        if this.frozen:
            throw("TypeError", "Cannot change a frozen array")
        if isinstance(this, (Vector, Typed)):
            raise Unsupported("changing the length of vectors and typed arrays")
        return function(this, *args)

    return checked


async def each(this, function):
    """Calls a function for every element there is, giving the index, the element and the result"""
    results = []
    for index in range(len(this.items)):
        if index < len(this.items) and this.items[index] is not HOLE:
            item = this.items[index]
            results.append((index, item, await call(function, UNDEFINED, [item, float(index), this])))
    return results


async def array_map(this, function):
    result = [HOLE] * len(this.items)
    for index, _, value in await each(this, function):
        result[index] = value
    return Arr(result)


async def array_filter(this, function):
    return Arr([item for _, item, keep in await each(this, function) if truthy(keep)])


async def array_for_each(this, function):
    await each(this, function)
    return UNDEFINED


async def array_find(this, function, position=False):
    for index, item in enumerate(this.values()):
        if truthy(await call(function, UNDEFINED, [item, float(index), this])):
            return float(index) if position else item
    return -1.0 if position else UNDEFINED


async def array_some(this, function):
    for index, item in enumerate(list(this.items)):
        if item is not HOLE and truthy(await call(function, UNDEFINED, [item, float(index), this])):
            return True
    return False


async def array_every(this, function):
    async def negated(_, args):
        return not truthy(await call(function, UNDEFINED, args))

    return not await array_some(this, Fn(negated))


async def array_reduce(this, function, *initial):
    items = [(index, item) for index, item in enumerate(this.items) if item is not HOLE]
    if initial:
        result = initial[0]
    elif items:
        result = items.pop(0)[1]
    else:
        throw("TypeError", "Reduce of empty array with no initial value")
    for index, item in items:
        result = await call(function, UNDEFINED, [result, item, float(index), this])
    return result


async def array_sort(this, function=UNDEFINED):
    present = [item for item in this.items if item is not HOLE and item is not UNDEFINED]
    undefineds = sum(item is UNDEFINED for item in this.items)

    async def before(a, b):
        """Whether `b` has to go before `a`"""
        if function is UNDEFINED:
            return to_string(b) < to_string(a)
        return to_number(await call(function, UNDEFINED, [a, b])) > 0

    # Merges, as any stable sort gives the same result when the function is consistent
    async def merge_sort(items):
        if len(items) < 2:
            return items
        middle = len(items) // 2
        left, right = await merge_sort(items[:middle]), await merge_sort(items[middle:])
        result = []
        while left and right:
            result.append((right if await before(left[0], right[0]) else left).pop(0))
        return result + left + right

    holes = len(this.items) - len(present) - undefineds
    this.items = await merge_sort(present) + [UNDEFINED] * undefineds + [HOLE] * holes
    return this


def array_push(this, *items):
    this.items += items
    return float(len(this.items))


def array_pop(this):
    item = this.items.pop() if this.items else UNDEFINED
    return UNDEFINED if item is HOLE else item


def array_splice(this, start_at=UNDEFINED, count=UNDEFINED, *items):
    first, _ = bounds(len(this.items), start_at, UNDEFINED)
    removed = min(max(integer(count, len(this.items)), 0), len(this.items) - first)
    result = Arr(this.items[first : first + removed])
    this.items[first : first + removed] = items
    return result


def array_concat(this, *others):
    items = list(this.items)
    for other in others:
        items += other.items if isinstance(other, Arr) and not isinstance(other, Typed) else [other]
    return Arr(items)


def array_index_of(this, wanted):
    for index, item in enumerate(this.items):
        if item is not HOLE and strict_equal(item, wanted):
            return float(index)
    return -1.0


def array_fill(this, value, start_at=UNDEFINED, end=UNDEFINED):
    first, last = bounds(len(this.items), start_at, end)
    for index in range(first, last):
        this.items[index] = value
    return this


ARRAY_METHODS = {
    "map": array_map,
    "filter": array_filter,
    "forEach": array_for_each,
    "find": array_find,
    "findIndex": lambda this, function: array_find(this, function, True),
    "some": array_some,
    "every": array_every,
    "reduce": array_reduce,
    "sort": mutable(array_sort),
    "push": mutable(array_push),
    "pop": mutable(array_pop),
    "splice": mutable(array_splice),
    "fill": mutable(array_fill),
    "concat": array_concat,
    "slice": lambda this, a=UNDEFINED, b=UNDEFINED: Arr(
        this.items[slice(*bounds(len(this.items), a, b))]
    ),
    "join": lambda this, separator=",": join(this, to_string(separator)),
    "indexOf": array_index_of,
    "includes": lambda this, wanted: any(
        same_value_key(item) == same_value_key(wanted) for item in this.values()
    ),
    "keys": lambda this: Arr([float(i) for i in range(len(this.items))]),
    "values": lambda this: Arr(this.values()),
    "entries": lambda this: Arr([Arr([float(i), item]) for i, item in enumerate(this.values())]),
}

VECTOR_OPS = {"add": "+", "sub": "-", "mul": "*", "div": "/", "mod": "%"}


def vector_op(this, other, name):
    if not is_number(other) and not (isinstance(other, Vector) and other.kind == this.kind):
        throw("Error", f"Only numbers and other {this.kind} can be used in .{name}()")
    others = [other] * len(this.items) if is_number(other) else other.items
    return Vector(this.kind, [binary(VECTOR_OPS[name], a, b) for a, b in zip(this.items, others)])


STRING_METHODS = {
    "split": lambda this, separator: Arr(
        list(this) if separator == "" else this.split(separator)
    ),
    "charCodeAt": lambda this, at=0.0: (
        float(ord(this[integer(at)])) if 0 <= integer(at) < len(this) else math.nan
    ),
    "slice": lambda this, a=UNDEFINED, b=UNDEFINED: this[slice(*bounds(len(this), a, b))],
    "startsWith": lambda this, text: this.startswith(text),
    "endsWith": lambda this, text: this.endswith(text),
    "includes": lambda this, text: text in this,
    "indexOf": lambda this, text: float(this.find(text)),
    "repeat": lambda this, count: this * integer(count),
    "padStart": lambda this, size, fill=" ": (
        (fill * integer(size))[: max(integer(size) - len(this), 0)] + this
    ),
}


def to_fixed(this, digits=0.0):
    if abs(this) >= 1e21 or math.isnan(this):
        return number_to_string(this)
    count = integer(digits)
    # Of the exact value, with ties going up
    numerator, denominator = abs(this).as_integer_ratio()
    scaled = (2 * numerator * 10**count + denominator) // (2 * denominator)
    text = str(scaled).rjust(count + 1, "0")
    sign = "-" if this < 0 else ""
    return sign + (f"{text[:-count]}.{text[-count:]}" if count else text)


NUMBER_METHODS = {
    "toFixed": to_fixed,
    "toString": lambda this, radix=10.0: number_to_string(this, integer(radix)),
}


def map_set(this, key, value):
    entry = same_value_key(key)
    this.entries[entry] = (this.entries.get(entry, (key,))[0], value)
    return this


def collection_get(this, key):
    return this.entries.get(same_value_key(key), (None, UNDEFINED))[1]


async def collection_for_each(this, function):
    for key, value in list(this.entries.values()):
        await call(function, UNDEFINED, [value, key, this])
    return UNDEFINED


def collection_clear(this):
    this.entries.clear()
    return UNDEFINED


COLLECTION_METHODS = {
    "get": collection_get,
    "set": map_set,
    "add": lambda this, item: map_set(this, item, item),
    "has": lambda this, key: same_value_key(key) in this.entries,
    "delete": lambda this, key: this.entries.pop(same_value_key(key), None) is not None,
    "clear": collection_clear,
    "forEach": collection_for_each,
    "keys": lambda this: Arr([key for key, _ in this.entries.values()]),
    "values": lambda this: Arr([value for _, value in this.entries.values()]),
    "entries": lambda this: Arr([Arr(entry) for entry in this.entries.values()]),
}


def js_round(value):
    """Halves go up. The fraction is exact, where adding 0.5 may round"""
    if math.isnan(value) or math.isinf(value):
        return value
    below = float(math.floor(value))
    return math.copysign(below + 1 if value - below >= 0.5 else below, value)


def whole(function):
    return lambda value: (
        value if math.isnan(value) or math.isinf(value) else math.copysign(float(function(value)), value)
    )


def extreme(pick, empty):
    def function(*values):
        if any(math.isnan(value) for value in values):
            return math.nan
        # 0 is more than -0
        return pick(values, key=lambda v: (v, math.copysign(1, v)), default=empty)

    return function


def number_function(function):
    def checked(_, args):
        try:
            return float(function(*[to_number(arg) for arg in args]))
        except ValueError:
            return math.nan
        except OverflowError:
            return math.inf

    return Fn(checked)


MATH = {
    "max": extreme(max, -math.inf),
    "min": extreme(min, math.inf),
    "abs": abs,
    "floor": whole(math.floor),
    "ceil": whole(math.ceil),
    "trunc": whole(math.trunc),
    "round": js_round,
    "sign": lambda v: v if v == 0 or math.isnan(v) else math.copysign(1, v),
    "sqrt": lambda v: math.sqrt(v),
    "hypot": math.hypot,
    "pow": js_pow,
    "fround": to_f32,
    "log2": lambda v: -math.inf if v == 0 else math.log2(v),
    # The digits of the ones below may differ in the last place, between JS engines too
    "sin": math.sin,
    "cos": math.cos,
    "tan": math.tan,
    "atan2": math.atan2,
    "exp": math.exp,
    "log": lambda v: -math.inf if v == 0 else math.log(v),
}


async def array_from(_, args):
    source, function = args[0], args[1] if len(args) > 1 else UNDEFINED
    if isinstance(source, Obj):
        items = [UNDEFINED] * integer(await get(source, "length"))
    else:
        items = iterate(source)
    if function is UNDEFINED:
        return Arr(items)
    return Arr([await call(function, UNDEFINED, [item, float(i)]) for i, item in enumerate(items)])


def own_keys(value):
    if isinstance(value, Arr):
        return [str(i) for i, item in enumerate(value.items) if item is not HOLE]
    if isinstance(value, Obj):
        return value.keys()
    raise Unsupported(f"keys of a {type(value).__name__}")


async def object_entries(_, args):
    return Arr([Arr([key, await get(args[0], key)]) for key in own_keys(args[0])])


async def object_values(_, args):
    return Arr([await get(args[0], key) for key in own_keys(args[0])])


async def object_assign(_, args):
    target, *sources = args
    for source in sources:
        if source is not None and source is not UNDEFINED:
            for key in own_keys(source):
                await put(target, key, await get(source, key))
    return target


def same_value(_, args):
    a, b = args
    if is_number(a) and is_number(b):
        both_nan = math.isnan(a) and math.isnan(b)
        return both_nan or (a == b and math.copysign(1, a) == math.copysign(1, b))
    return strict_equal(a, b)


def freeze(_, args):
    args[0].frozen = True
    return args[0]


def parse_int(_, args):
    text, base = to_string(args[0]).strip(), integer(args[1]) if len(args) > 1 else 10
    sign = -1.0 if text[:1] == "-" else 1.0
    digits = ""
    for char in text.lstrip("+-").lower():
        if char not in "0123456789abcdefghijklmnopqrstuvwxyz"[: base or 10]:
            break
        digits += char
    return sign * float(int(digits, base or 10)) if digits else math.nan


ERRORS = {"Error", "TypeError", "RangeError"}


def error_constructor(kind):
    def construct(_, args):
        return make_error(kind, to_string(args[0]) if args else "")

    return Fn(construct, kind)


def promise_reject(_, args):
    promise = Promise()
    promise.reject(args[0])
    return promise


GLOBALS = {
    "undefined": UNDEFINED,
    "NaN": math.nan,
    "Infinity": math.inf,
    "Math": Obj(
        {
            **{name: number_function(function) for name, function in MATH.items()},
            "PI": math.pi,
            "E": math.e,
            "SQRT2": math.sqrt(2),
        },
        "Math",
    ),
    "Number": Fn(
        lambda _, args: to_number(args[0]) if args else 0.0,
        "Number",
        {
            "isFinite": Fn(lambda _, a: is_number(a[0]) and math.isfinite(a[0])),
            "isNaN": Fn(lambda _, a: is_number(a[0]) and math.isnan(a[0])),
            "isInteger": Fn(lambda _, a: is_number(a[0]) and a[0].is_integer()),
            "MAX_SAFE_INTEGER": float(2**53 - 1),
        },
    ),
    "String": Fn(lambda _, args: to_string(args[0]) if args else "", "String"),
    "Boolean": Fn(lambda _, args: truthy(args[0]) if args else False, "Boolean"),
    "parseInt": Fn(parse_int, "parseInt"),
    "Object": Fn(
        lambda *_: Obj(),
        "Object",
        {
            "keys": Fn(lambda _, args: Arr(own_keys(args[0]))),
            "values": Fn(object_values),
            "entries": Fn(object_entries),
            "assign": Fn(object_assign),
            "is": Fn(same_value),
            "freeze": Fn(freeze),
            "isFrozen": Fn(lambda _, args: getattr(args[0], "frozen", True)),
            "hasOwn": Fn(lambda _, args: property_key(args[1]) in own_keys(args[0])),
        },
    ),
    "Array": Fn(
        lambda _, args: Arr([HOLE] * integer(args[0])) if len(args) == 1 and is_number(args[0]) else Arr(args),
        "Array",
        {
            "isArray": Fn(lambda _, a: isinstance(a[0], Arr) and not isinstance(a[0], Typed)),
            "from": Fn(array_from),
        },
    ),
    "Map": Fn(lambda _, args: JsMap([e.items for e in iterate(args[0])] if args else ()), "Map"),
    "Set": Fn(lambda _, args: JsSet(iterate(args[0]) if args else ()), "Set"),
    "Promise": Fn(
        None,
        "Promise",
        {
            "resolve": Fn(lambda _, args: promise_of(args[0] if args else UNDEFINED)),
            "reject": Fn(promise_reject),
            "all": Fn(lambda this, args: promise_all(this, args[0])),
        },
    ),
    "console": Obj(
        {"log": Fn(lambda _, args: print(*map(to_string, args), file=sys.stderr) or UNDEFINED)}
    ),
    **{kind: error_constructor(kind) for kind in ERRORS},
    **{
        kind: Fn(
            lambda _, args, kind=kind: Typed(
                kind, [0.0] * integer(args[0]) if not args or is_number(args[0]) else iterate(args[0])
            ),
            kind,
        )
        for kind in Typed.CASTS
    },
}

# --- The IR. tinyest's nodes first, then the ones `src/ir/nodes.ts` adds

(BLOCK, BINARY, ASSIGN, LOGICAL, UNARY, NUMBER, CALL, MEMBER, INDEX, IDENTIFIER) = range(10)
(RETURN, IF, LET, CONST, FOR, WHILE, CONTINUE, BREAK, FOR_OF, SWITCH) = range(10, 20)
(ARRAY, PRE, POST, STRING, OBJECT, CONDITIONAL, NULL, BOOLEAN, TEMPLATE) = range(100, 109)
(CAPTURED, FUNC, JS_OBJECT, SPREAD, AWAIT, NEW, THROW, TRY, CHAIN, SEQUENCE) = range(200, 210)
(DECLARE, OBJECT_PATTERN, ARRAY_PATTERN, DEFAULT, REST, BIGINT, REGEX, THIS) = range(210, 218)
(FOR_IN, DO_WHILE, EMPTY, HOLE_NODE) = range(218, 222)

KNOWN = {*range(20), *range(100, 109), *range(200, 222)} - {REGEX}
ARROW, ASYNC = 1, 2
SHORT_CIRCUIT = object()


class Scope:
    def __init__(self, parent, frame):
        self.vars = {}
        self.parent = parent
        self.frame = frame

    def find(self, name):
        scope = self
        while scope:
            if name in scope.vars:
                return scope
            scope = scope.parent
        throw("ReferenceError", f"{name} is not defined")

    def read(self, name):
        value = self.find(name).vars[name]
        if value is TDZ:
            throw("ReferenceError", f"Cannot access '{name}' before initialization")
        return value


class Frame:
    """What a function that isn't an arrow brings: `this` and `arguments`"""

    def __init__(self, this, args, captures, function_scope):
        self.this = this
        self.args = args
        self.captures = captures
        self.scope = function_scope


class Cell:
    """A variable outside of functions that changes, shared by the ones that use it"""

    def __init__(self, value):
        self.value = value


def names_in(pattern):
    if isinstance(pattern, str):
        return [pattern]
    if not isinstance(pattern, list):
        return []
    kind = pattern[0]
    if kind == OBJECT_PATTERN:
        rest = names_in(pattern[2]) if pattern[2] else []
        return [name for prop in pattern[1] for name in names_in(prop[2])] + rest
    if kind == ARRAY_PATTERN:
        return [name for item in pattern[1] if item is not None for name in names_in(item)]
    return names_in(pattern[1]) if kind in (DEFAULT, REST) else []


def var_names(node):
    """Variables declared with `var`, which belong to the function around"""
    if not isinstance(node, list) or (node and node[0] == FUNC and len(node) >= 5):
        return
    if len(node) == 3 and node[0] == DECLARE and node[1] == "var":
        for pattern, _ in node[2]:
            yield from names_in(pattern)
    for item in node:
        yield from var_names(item)


def hoist(statements, scope):
    for node in statements:
        if not isinstance(node, list):
            continue
        if node[0] in (LET, CONST):
            scope.vars[node[1]] = TDZ
        elif node[0] == DECLARE and node[1] != "var":
            for pattern, _ in node[2]:
                scope.vars.update((name, TDZ) for name in names_in(pattern))
        elif node[0] == FUNC and node[1]:
            scope.vars[node[1]] = make_function(node, scope)


def make_function(node, scope):
    name, params, body, flags = node[1], node[2], node[3], node[4]
    is_block = isinstance(body, list) and body[0] == BLOCK

    async def run(this, args):
        inner = Scope(scope, scope.frame)
        if not flags & ARROW:
            inner.frame = Frame(this, args, scope.frame.captures, inner)
            if name and name not in inner.vars:
                inner.vars[name] = function
        for param in params:
            inner.vars.update((found, TDZ) for found in names_in(param))
        await bind(Arr(args), [ARRAY_PATTERN, params], inner, True)
        if not is_block:
            return await evaluate(body, inner)
        for found in var_names(body):
            inner.vars.setdefault(found, UNDEFINED)
        completion = await execute(body, inner)
        return completion[1] if completion and completion[0] == "return" else UNDEFINED

    function = Fn(
        (lambda this, args: start(run(this, args))) if flags & ASYNC else run, name or ""
    )
    function.constructs = False
    return function


async def assign(target, value, scope, declares=False):
    if isinstance(target, str) or target[0] == IDENTIFIER:
        name = target if isinstance(target, str) else target[1]
        (scope if declares else scope.find(name)).vars[name] = value
    elif target[0] == CAPTURED:
        cell = scope.frame.captures[target[1]]
        if not isinstance(cell, Cell):
            throw("TypeError", "Assignment to constant variable.")
        cell.value = value
    elif target[0] == MEMBER:
        await put(await evaluate(target[1], scope), target[2], value)
    elif target[0] == INDEX:
        await put(await evaluate(target[1], scope), await evaluate(target[2], scope), value)
    else:
        await bind(value, target, scope, declares)


async def bind(value, pattern, scope, declares):
    """Takes a value apart into variables, or into whatever can be assigned"""
    kind = pattern[0] if isinstance(pattern, list) else None
    if kind == DEFAULT:
        if value is UNDEFINED:
            value = await evaluate(pattern[2], scope)
        await bind(value, pattern[1], scope, declares)
    elif kind == ARRAY_PATTERN:
        items = iterate(value)
        for index, item in enumerate(pattern[1]):
            if item is None:
                continue
            if isinstance(item, list) and item[0] == REST:
                await bind(Arr(items[index:]), item[1], scope, declares)
            else:
                found = items[index] if index < len(items) else UNDEFINED
                await bind(found, item, scope, declares)
    elif kind == OBJECT_PATTERN:
        if value is None or value is UNDEFINED:
            throw("TypeError", f"Cannot destructure {to_string(value)}")
        taken = []
        for key, computed, item in pattern[1]:
            name = property_key(await evaluate(key, scope)) if computed else key
            taken.append(name)
            await bind(await get(value, name), item, scope, declares)
        if pattern[2]:
            rest = Obj({key: await get(value, key) for key in own_keys(value) if key not in taken})
            await bind(rest, pattern[2], scope, declares)
    else:
        await assign(pattern, value, scope, declares)


async def evaluate_list(nodes, scope):
    result = []
    for node in nodes:
        if isinstance(node, list) and node[0] == SPREAD:
            result += iterate(await evaluate(node[1], scope))
        elif isinstance(node, list) and node[0] == HOLE_NODE:
            result.append(HOLE)
        else:
            result.append(await evaluate(node, scope))
    return result


async def callee_of(node, scope):
    """A function to call, and what it's a method of"""
    kind = node[0] if isinstance(node, list) else None
    if kind in (MEMBER, INDEX):
        owner = await evaluate(node[1], scope)
        key = node[2] if kind == MEMBER else await evaluate(node[2], scope)
        return await get(owner, key), owner
    if kind == CHAIN and node[1] != "c":
        owner = await evaluate_chain(node[2], scope)
        if owner is SHORT_CIRCUIT or (node[3] and (owner is None or owner is UNDEFINED)):
            return SHORT_CIRCUIT, UNDEFINED
        key = node[4] if node[1] == "m" else await evaluate(node[4], scope)
        return await get(owner, key), owner
    return await evaluate_chain(node, scope), UNDEFINED


async def evaluate_chain(node, scope):
    """The links of a chain up to a node, or `SHORT_CIRCUIT` once one of them stopped it"""
    if not (isinstance(node, list) and node[0] == CHAIN):
        return await evaluate(node, scope)
    if node[1] != "c":
        return (await callee_of(node, scope))[0]
    function, this = await callee_of(node[2], scope)
    if function is SHORT_CIRCUIT or (node[3] and (function is None or function is UNDEFINED)):
        return SHORT_CIRCUIT
    return await call(function, this, await evaluate_list(node[4], scope))


async def evaluate(node, scope):
    if isinstance(node, str):
        if node == "undefined":
            return UNDEFINED
        if node == "arguments":
            raise Unsupported("arguments")
        return scope.read(node)
    if isinstance(node, bool):
        return node
    if isinstance(node, Known):
        return node.value
    kind = node[0]
    if kind == CAPTURED:
        value = scope.frame.captures[node[1]]
        return value.value if isinstance(value, Cell) else value
    if kind == NUMBER:
        return to_number(node[1])
    if kind == STRING:
        return units(node[1])
    if kind == IDENTIFIER:
        return await evaluate(node[1], scope)
    if kind == BINARY:
        left = await evaluate(node[1], scope)
        return binary(node[2], left, await evaluate(node[3], scope))
    if kind == MEMBER:
        return await get(await evaluate(node[1], scope), node[2])
    if kind == INDEX:
        owner = await evaluate(node[1], scope)
        return await get(owner, await evaluate(node[2], scope))
    if kind == CALL:
        function, this = await callee_of(node[1], scope)
        return await call(function, this, await evaluate_list(node[2], scope))
    if kind == LOGICAL:
        left = await evaluate(node[1], scope)
        return left if stops(node[2], left) else await evaluate(node[3], scope)
    if kind == ASSIGN:
        return await evaluate_assignment(node, scope)
    if kind == UNARY:
        return await evaluate_unary(node, scope)
    if kind in (PRE, POST):
        target = await reference(node[2], scope)
        old = await evaluate(target, scope)
        old = old if is_big(old) else to_number(old)
        one = 1 if is_big(old) else 1.0
        new = old + one if node[1] == "++" else old - one
        await assign(target, new, scope)
        return new if kind == PRE else old
    if kind == CONDITIONAL:
        return await evaluate(node[2] if truthy(await evaluate(node[1], scope)) else node[3], scope)
    if kind == ARRAY:
        return Arr(await evaluate_list(node[1], scope))
    if kind == OBJECT:
        entries = (
            node[1].items() if isinstance(node[1], dict) else [(k, v) for k, v, _ in node[1]]
        )
        if not isinstance(node[1], dict) and any(computed for _, _, computed in node[1]):
            raise Unsupported("tinyest's computed keys")
        return Obj({key: await evaluate(value, scope) for key, value in entries})
    if kind == JS_OBJECT:
        return await evaluate_object(node, scope)
    if kind == TEMPLATE:
        text = units(node[1][0])
        for quasi, item in zip(node[1][1:], node[2]):
            text += to_string(await evaluate(item, scope)) + units(quasi)
        return text
    if kind == FUNC:
        return make_function(node, scope)
    if kind == CHAIN:
        result = await evaluate_chain(node, scope)
        return UNDEFINED if result is SHORT_CIRCUIT else result
    if kind == AWAIT:
        return await promise_of(await evaluate(node[1], scope))
    if kind == NEW:
        constructor = await evaluate(node[1], scope)
        args = await evaluate_list(node[2], scope)
        if hasattr(constructor, "constructs") or not is_callable(constructor):
            raise Unsupported("new with a function of the program")
        return await call(constructor, UNDEFINED, args)
    if kind == NULL:
        return None
    if kind == BOOLEAN:
        return node[1]
    if kind == BIGINT:
        return int(node[1], 0)
    if kind == THIS:
        return scope.frame.this
    if kind == SEQUENCE:
        return (await evaluate_list(node[1], scope))[-1]
    raise Unsupported(f"IR nodes of type {kind}")


def stops(op, left):
    if op == "??":
        return left is not None and left is not UNDEFINED
    return truthy(left) == (op == "||")


class Known(list):
    """A node that was worked out already"""

    def __init__(self, value):
        super().__init__([None])
        self.value = value


async def reference(target, scope):
    """The target of an assignment with its object and key worked out, for them to run once"""
    if isinstance(target, list) and target[0] in (MEMBER, INDEX):
        owner = await evaluate(target[1], scope)
        key = target[2] if target[0] == MEMBER else await evaluate(target[2], scope)
        return [INDEX, Known(owner), Known(key)]
    return target


async def evaluate_assignment(node, scope):
    _, target, op, value = node
    if op == "=":
        if isinstance(target, list) and target[0] in (OBJECT_PATTERN, ARRAY_PATTERN):
            result = await evaluate(value, scope)
        else:
            target = await reference(target, scope)
            result = await evaluate(value, scope)
        await assign(target, result, scope)
        return result
    target = await reference(target, scope)
    current = await evaluate(target, scope)
    if op in ("&&=", "||=", "??="):
        if stops(op[:-1], current):
            return current
        result = await evaluate(value, scope)
    else:
        result = binary(op[:-1], current, await evaluate(value, scope))
    await assign(target, result, scope)
    return result


async def evaluate_unary(node, scope):
    _, op, operand = node
    if op == "typeof" and isinstance(operand, str) and operand != "undefined":
        return type_of(scope.read(operand))
    if op == "delete":
        if not (isinstance(operand, list) and operand[0] in (MEMBER, INDEX)):
            raise Unsupported("delete of something that isn't a property")
        owner = await evaluate(operand[1], scope)
        key = operand[2] if operand[0] == MEMBER else await evaluate(operand[2], scope)
        if getattr(owner, "frozen", False):
            throw("TypeError", "Cannot delete property of a frozen object")
        if isinstance(owner, Obj):
            owner.props.pop(property_key(key), None)
        elif has_property(owner, key):
            owner.items[int(key)] = HOLE
        return True
    value = await evaluate(operand, scope)
    if op == "typeof":
        return type_of(value)
    if op == "!":
        return not truthy(value)
    if op == "void":
        return UNDEFINED
    if is_big(value) and op != "+":
        return -value if op == "-" else ~value
    if op == "~":
        return float(~to_int32(value))
    return -to_number(value) if op == "-" else to_number(value)


async def evaluate_object(node, scope):
    result = Obj()
    for member in node[1]:
        if member[0] == "...":
            source = await evaluate(member[1], scope)
            if source is not None and source is not UNDEFINED:
                for key in own_keys(source):
                    result.props[key] = await get(source, key)
            continue
        kind, key, computed, value = member
        if computed:
            key = property_key(await evaluate(key, scope))
        elif key == "__proto__":
            raise Unsupported("__proto__")
        value = await evaluate(value, scope)
        if kind in "gs":
            accessor = result.props.get(key)
            accessor = accessor if isinstance(accessor, Accessor) else Accessor()
            setattr(accessor, "get" if kind == "g" else "set", value)
            value = accessor
        result.props[key] = value
    return result


# Statements return `None`, or what makes the ones after them not run


async def execute_all(statements, scope):
    for statement in statements:
        completion = await execute(statement, scope)
        if completion:
            return completion
    return None


async def declare(node, scope):
    if node[0] in (LET, CONST):
        scope.vars[node[1]] = await evaluate(node[2], scope) if len(node) > 2 else UNDEFINED
        return
    for pattern, init in node[2]:
        if node[1] == "var":
            if init is not None:
                await bind(await evaluate(init, scope), pattern, scope, False)
        else:
            value = UNDEFINED if init is None else await evaluate(init, scope)
            await bind(value, pattern, scope, True)


def loop_ends(completion):
    """Whether a loop is done, and with what"""
    if not completion or completion[0] == "continue":
        return False, None
    return True, completion if completion[0] == "return" else None


def is_declaration(node):
    return isinstance(node, list) and node[0] in (LET, CONST, DECLARE)


async def execute(node, scope):
    kind = node[0] if isinstance(node, list) else None
    if kind == BLOCK:
        inner = Scope(scope, scope.frame)
        hoist(node[1], inner)
        return await execute_all(node[1], inner)
    if kind == RETURN:
        return ("return", await evaluate(node[1], scope) if len(node) > 1 else UNDEFINED)
    if kind == IF:
        if truthy(await evaluate(node[1], scope)):
            return await execute(node[2], scope)
        return await execute(node[3], scope) if len(node) > 3 else None
    if kind in (LET, CONST, DECLARE):
        return await declare(node, scope)
    if kind == EMPTY:
        return None
    if kind == FUNC and node[1]:
        return None  # Hoisted
    if kind == BREAK:
        return ("break",)
    if kind == CONTINUE:
        return ("continue",)
    if kind == THROW:
        raise Throw(await evaluate(node[1], scope))
    if kind == TRY:
        return await execute_try(node, scope)
    if kind == SWITCH:
        return await execute_switch(node, scope)
    if kind == FOR:
        return await execute_for(node, scope)
    if kind in (WHILE, DO_WHILE):
        test, body = (node[1], node[2]) if kind == WHILE else (node[2], node[1])
        first = kind == DO_WHILE
        while first or truthy(await evaluate(test, scope)):
            first = False
            ends, completion = loop_ends(await execute(body, scope))
            if ends:
                return completion
        return None
    if kind in (FOR_OF, FOR_IN):
        source = await evaluate(node[2], scope)
        items = iterate(source) if kind == FOR_OF else own_keys(source)
        for item in items:
            inner = Scope(scope, scope.frame)
            left = node[1]
            if is_declaration(left):
                pattern = left[1] if left[0] in (LET, CONST) else left[2][0][0]
                var = left[0] == DECLARE and left[1] == "var"
                await bind(item, pattern, inner, not var)
            else:
                await bind(item, left, inner, False)
            ends, completion = loop_ends(await execute(node[3], inner))
            if ends:
                return completion
        return None
    await evaluate(node, scope)
    return None


async def execute_try(node, scope):
    _, block, param, handler, finalizer = node
    completion = None
    pending = None
    try:
        completion = await execute(block, scope)
    except Throw as error:
        pending = error
    if pending and handler:
        inner = Scope(scope, scope.frame)
        try:
            if param is not None:
                await bind(pending.value, param, inner, True)
            pending = None
            completion = await execute(handler, inner)
        except Throw as error:
            pending = error
    if finalizer:
        final = await execute(finalizer, scope)
        if final:
            return final
    if pending:
        raise pending
    return completion


async def execute_switch(node, scope):
    value = await evaluate(node[1], scope)
    inner = Scope(scope, scope.frame)
    cases = node[2]
    hoist([statement for _, body in cases for statement in body], inner)
    chosen = None
    for index, (test, _) in enumerate(cases):
        if test is not None and strict_equal(value, await evaluate(test, inner)):
            chosen = index
            break
    if chosen is None:
        chosen = next((i for i, (test, _) in enumerate(cases) if test is None), len(cases))
    for _, body in cases[chosen:]:
        completion = await execute_all(body, inner)
        if completion:
            return None if completion[0] == "break" else completion
    return None


async def execute_for(node, scope):
    _, init, test, update, body = node
    inner = Scope(scope, scope.frame)
    if init is not None:
        if is_declaration(init):
            await declare(init, inner)
        else:
            await evaluate(init, inner)
    while True:
        # Functions made in the loop keep the variables of the iteration they were made in
        iteration = Scope(scope, scope.frame)
        iteration.vars = dict(inner.vars)
        inner = iteration
        if test is not None and not truthy(await evaluate(test, inner)):
            return None
        ends, completion = loop_ends(await execute(body, inner))
        if ends:
            return completion
        following = Scope(scope, scope.frame)
        following.vars = dict(inner.vars)
        inner = following
        if update is not None:
            await evaluate(update, inner)


# --- Data in and out of buffers


SCALARS = {"f32": "f", "u32": "I", "i32": "i", "f16": "e"}
VECTOR_SCALARS = {"f": "f", "u": "I", "i": "i", "h": "e"}


def pack(code, value):
    number = to_number(value)
    if code == "I":
        return struct.pack("<I", to_uint32(number))
    if code == "i":
        return struct.pack("<i", to_int32(number))
    return struct.pack(f"<{code}", to_f32(number) if code == "f" else to_f16(number))


class Schema(Host):
    def __init__(self, art):
        self.art = art
        self.size = art.get("size", 0)

    async def write(self, output, offset, value, art=None):
        art = art or self.art
        kind = art["type"]
        if kind == "d":
            key = art["key"]
            if key in SCALARS:
                output[offset : offset + art["size"]] = pack(SCALARS[key], value)
                return
            if key.startswith("vec") and key[4:] in VECTOR_SCALARS:
                code = VECTOR_SCALARS[key[4:]]
                width = struct.calcsize(code)
                for index in range(int(key[3])):
                    at = offset + index * width
                    output[at : at + width] = pack(code, await get(value, float(index)))
                return
            raise Unsupported(f"writing d.{key}")
        if kind == "struct":
            for (key, prop), at in zip(art["props"], art["offsets"]):
                await self.write(output, offset + at, await get(value, key), prop)
            return
        if kind == "array":
            if isinstance(value, Typed):
                data = value.bytes()[: art["size"]]
                output[offset : offset + len(data)] = data
                return
            for index in range(art["count"]):
                item = await get(value, float(index))
                await self.write(output, offset + index * art["stride"], item, art["element"])
            return
        if kind in ("decorated", "atomic"):
            await self.write(output, offset, value, art["inner"])
            return
        raise Unsupported(f"writing a {kind}")

    async def make(self, args, art=None):
        """What calling the schema does"""
        art = art or self.art
        kind = art["type"]
        value = args[0] if args else UNDEFINED
        if kind == "d":
            key = art["key"]
            if key.startswith("vec"):
                flat = [
                    item
                    for arg in args
                    if arg is not UNDEFINED
                    for item in (arg.values() if isinstance(arg, Arr) else [arg])
                ]
                return Vector(f"{key[:4]}<bool>" if key[4] == "b" else key, flat)
            if key in SCALARS or key == "bool":
                return cast("h" if key == "f16" else key[0], value)
            raise Unsupported(f"calling d.{key}")
        if kind == "struct":
            result = Obj()
            for key, prop in art["props"]:
                item = UNDEFINED if value is UNDEFINED else await get(value, key)
                result.props[key] = await self.make([item], prop)
            return result
        if kind == "array":
            count = art["count"]
            if value is not UNDEFINED and len(value.items) != count:
                throw("Error", f"Array schema of {count} elements called with {len(value.items)}.")
            items = [UNDEFINED] * count if value is UNDEFINED else value.values()
            return Arr([await self.make([item], art["element"]) for item in items])
        return value


def schema_value(art):
    schema = Schema(art)
    function = Fn(lambda _, args: schema.make(args), "schema")
    function.schema = schema
    return function


def array_of(art):
    """`d.arrayOf(T)`, which takes the length"""

    def sized(_, args):
        count = args[0]
        if not is_number(count) or not count.is_integer() or count < 0:
            throw("Error", "Cannot create array schema with invalid element count.")
        return schema_value({**art, "count": int(count), "size": int(count) * art["stride"]})

    return Fn(sized, "arrayOf")


# --- A GPU that logs what it's asked for

log = []


class Mock(Host):
    """An object of WebGPU"""

    def __init__(self, kind, desc):
        self.ref = f"#{kind}{next_id()}"
        self.kind = kind
        log.append({"kind": kind, "id": int(self.ref[len(kind) + 1 :]), "desc": plain(desc)})

    @property
    def id(self):
        return int(self.ref[len(self.kind) + 1 :])


counter = iter(range(10**9))


def next_id():
    return next(counter)


def plain(value):
    """A value as the mock of the tests logs it"""
    if isinstance(value, dict):
        return {key: plain(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [plain(item) for item in value]
    if isinstance(value, Obj):
        return {key: plain(value.props[key]) for key in value.keys() if value.props[key] is not UNDEFINED}
    if isinstance(value, Typed):
        return f"<{len(value.bytes())} bytes>"
    if isinstance(value, Arr):
        return [plain(item) for item in value.values()]
    if isinstance(value, Mock):
        return value.ref
    if value is UNDEFINED:
        return None
    return int(value) if is_number(value) and value.is_integer() else value


def recorder(kind, name):
    def record(this, *args):
        log.append({"kind": f"{kind}.{name}", "id": this.id, "desc": plain(list(args))})
        if name == "beginComputePass":
            return Pass("computePass", {})
        if name == "finish":
            return Mock("commandBuffer", {})
        return UNDEFINED

    return record


class Pass(Mock):
    js = {
        name: recorder("computePass", name)
        for name in ("setPipeline", "setBindGroup", "dispatchWorkgroups", "end")
    }


class Encoder(Mock):
    js = {name: recorder("commandEncoder", name) for name in ("beginComputePass", "finish")}


class RawBuffer(Mock):
    def __init__(self, desc):
        super().__init__("buffer", desc)
        self.size = plain(desc)["size"]

    js = {"size": Getter(lambda this: float(this.size)), "destroy": lambda this: UNDEFINED}


def write_buffer(_, buffer, offset, data):
    log.append(
        {
            "kind": "queue.writeBuffer",
            "id": buffer.id,
            "desc": {"offset": int(offset), "bytes": list(data.bytes() if isinstance(data, Typed) else data)},
        }
    )
    return UNDEFINED


def submit(_, buffers):
    log.append({"kind": "queue.submit", "id": -1, "desc": plain(buffers)})
    return UNDEFINED


class Queue(Host):
    js = {"writeBuffer": write_buffer, "submit": submit}


class Device(Host):
    js = {
        "queue": Getter(lambda this: this.queue),
        "createBuffer": lambda this, desc: RawBuffer(desc),
        "createCommandEncoder": lambda this, desc=UNDEFINED: Encoder("commandEncoder", {}),
    }

    def __init__(self):
        self.queue = Queue()


# --- What `src/runtime` is to JS


USAGES = {"uniform": 0x40, "storage": 0x80, "vertex": 0x20, "index": 0x10, "indirect": 0x100}


class Buffer(Host):
    def __init__(self, root, size, schema=None, initial=UNDEFINED, usage=0x4 | 0x8):
        self.root, self.size, self.schema = root, size, schema
        self.initial, self.usage, self.raw = initial, usage, None

    async def bytes_of(self, value):
        output = bytearray(self.size)
        if isinstance(value, Typed):
            value = value.bytes()
        if isinstance(value, bytes):
            output[: len(value)] = value
        else:
            await self.schema.write(output, 0, value)
        return bytes(output)

    async def unwrap(self):
        if not self.raw:
            mapped = self.initial is not UNDEFINED
            self.raw = RawBuffer({"size": self.size, "usage": self.usage, "mappedAtCreation": mapped})
            if mapped:
                data = list(await self.bytes_of(self.initial))
                log.append(
                    {"kind": "buffer.initialData", "id": self.raw.id, "desc": {"offset": 0, "bytes": data}}
                )
        return self.raw

    async def write(self, value):
        raw = await self.unwrap()
        if isinstance(value, Typed):
            write_buffer(None, raw, 0, value.bytes())
        else:
            write_buffer(None, raw, 0, await self.bytes_of(value))
        return UNDEFINED

    def use(self, *usages):
        for usage in usages:
            self.usage |= USAGES[usage]
        return self

    def destroy(self):
        self.raw = None
        return UNDEFINED

    js = {
        "write": write,
        "$usage": use,
        "$name": lambda this, _: this,
        "destroy": destroy,
    }


class Layout(Host):
    def __init__(self, art):
        self.art = art


class BindGroup(Host):
    def __init__(self, root, layout, entries):
        self.root, self.layout, self.entries, self.raw = root, layout, entries, None

    async def unwrap(self):
        if not self.raw:
            layout = self.root.raw_layout(self.layout)
            entries = []
            for binding, key in enumerate(self.layout.art["keys"]):
                value = self.entries.get(key) or self.entries.get(binding)
                if value is None:
                    if key is not None:
                        throw("Error", f"[@typegpu/prune] Missing bind group entry '{key}'.")
                    continue
                raw = await value.unwrap() if isinstance(value, Buffer) else value
                if not isinstance(raw, RawBuffer):
                    raise Unsupported("binding anything but buffers")
                entries.append({"binding": binding, "resource": {"buffer": raw}})
            self.raw = Mock("bindGroup", {"layout": layout, "entries": entries})
        return self.raw


class ComputePipeline(Host):
    def __init__(self, root, art, bound=None, cache=None):
        self.root, self.art = root, art
        self.bound, self.cache = bound or {}, {} if cache is None else cache

    def with_(self, target):
        if not isinstance(target, BindGroup):
            raise Unsupported("recording into passes")
        bound = {**self.bound, id(target.layout): target}
        return ComputePipeline(self.root, self.art, bound, self.cache)

    def unwrap(self):
        if "raw" not in self.cache:
            layouts = [self.root.raw_layout(self.root.layout(g["layout"])) for g in self.art["groups"]]
            layout = Mock("pipelineLayout", {"bindGroupLayouts": layouts})
            module = self.root.shader_module(self.art["shader"])
            self.cache["raw"] = Mock(
                "computePipeline", {"layout": layout, "compute": {"module": module}}
            )
        return self.cache["raw"]

    async def dispatch(self, x, y=1.0, z=1.0):
        encoder = Encoder("commandEncoder", {})
        run_pass = recorder("commandEncoder", "beginComputePass")(encoder)
        recorder("computePass", "setPipeline")(run_pass, self.unwrap())
        for index, group in enumerate(self.art["groups"]):
            layout = self.root.layout(group["layout"])
            bound = self.bound.get(id(layout))
            if not bound and "bindGroup" in group:
                bound = self.root.bind_group(group["bindGroup"])
            if not bound:
                throw("Error", f"[@typegpu/prune] Missing bind group for group index {index}.")
            recorder("computePass", "setBindGroup")(run_pass, float(index), await bound.unwrap())
        recorder("computePass", "dispatchWorkgroups")(run_pass, x, y, z)
        recorder("computePass", "end")(run_pass)
        submit(None, [recorder("commandEncoder", "finish")(encoder)])
        return UNDEFINED

    js = {"with": with_, "dispatchWorkgroups": dispatch}


def memo(create):
    cache = {}

    def lookup(self, index):
        key = (id(self), index)
        if key not in cache:
            cache[key] = create(self, index)
        return cache[key]

    return lookup


SPECIAL = {"NaN": math.nan, "Infinity": math.inf, "-Infinity": -math.inf, "-0": -0.0}


def number_of(value):
    if isinstance(value, str):
        return int(value[:-1]) if value.endswith("n") else SPECIAL[value]
    return float(value)


class Root(Host):
    """An artifact, attached to a device"""

    def __init__(self, artifact, device):
        self.artifact, self.device = artifact, device
        self.raw_layouts, self.heap, self.cells, self.functions = {}, {}, {}, {}

    async def create_buffer(self, schema, initial=UNDEFINED, *usages):
        found = getattr(schema, "schema", None)
        if not found:
            raise Unsupported("buffers without a schema")
        return Buffer(self, found.size, found, initial).use(*usages)

    js = {
        "device": Getter(lambda this: this.device),
        "createBuffer": create_buffer,
        "createUniform": lambda this, s, i=UNDEFINED: this.create_buffer(s, i, "uniform"),
        "createMutable": lambda this, s, i=UNDEFINED: this.create_buffer(s, i, "storage"),
        "createReadonly": lambda this, s, i=UNDEFINED: this.create_buffer(s, i, "storage"),
        "createBindGroup": lambda this, layout, entries: BindGroup(this, layout, entries.props),
        "unwrap": lambda this, resource: resource.unwrap(),
    }

    def raw_layout(self, layout):
        if id(layout) not in self.raw_layouts:
            entries = layout.art["entries"]
            self.raw_layouts[id(layout)] = Mock("bindGroupLayout", {"entries": entries})
        return self.raw_layouts[id(layout)]

    layout = memo(lambda self, i: Layout(self.artifact["layouts"][i]))
    schema = memo(lambda self, i: schema_value(self.artifact["schemas"][i]))
    pipeline = memo(lambda self, i: ComputePipeline(self, self.artifact["computePipelines"][i]))
    shader_module = memo(lambda self, i: Mock("shaderModule", {"code": self.artifact["shaders"][i]}))

    @memo
    def buffer(self, index):
        art = self.artifact["buffers"][index]
        initial = base64.b64decode(art["bytes"]) if "bytes" in art else UNDEFINED
        schema = Schema(self.artifact["schemas"][art["codec"]]) if "codec" in art else None
        return Buffer(self, art["size"], schema, initial, art["usage"])

    @memo
    def bind_group(self, index):
        art = self.artifact["bindGroups"][index]
        entries = {}
        for binding, ref in enumerate(art["entries"]):
            if ref is not None:
                if "buffer" not in ref:
                    raise Unsupported("binding anything but buffers")
                entries[binding] = self.buffer(ref["buffer"])
        return BindGroup(self, self.layout(art["layout"]), entries)

    def value(self, node):
        """A value the artifact describes. Objects are there before what is in them, for cycles"""
        kind = node["kind"]
        if kind == "heap":
            if node["id"] not in self.heap:
                self.create(
                    self.artifact["heap"][node["id"]],
                    lambda made: self.heap.__setitem__(node["id"], made),
                )
            return self.heap[node["id"]]
        return self.create(node, lambda made: None)

    def create(self, node, made):
        kind = node["kind"]
        if kind in ("object", "array"):
            result = Obj() if kind == "object" else Arr()
            made(result)
            if kind == "object":
                for key, item in node["entries"].items():
                    result.props[units(key)] = (
                        self.accessor(item) if item["kind"] == "accessor" else self.value(item)
                    )
            else:
                for item in node["items"]:
                    result.items.append(HOLE if item["kind"] == "hole" else self.value(item))
            result.frozen = "frozen" in node
            return result
        if kind in ("map", "set"):
            result = JsMap() if kind == "map" else JsSet()
            made(result)
            for entry in node["entries"] if kind == "map" else node["items"]:
                key, item = entry if kind == "map" else (entry, entry)
                map_set(result, self.value(key), self.value(item))
            return result
        simple = {
            "value": lambda: self.literal(node["value"]),
            "number": lambda: SPECIAL[node["value"]],
            "undefined": lambda: UNDEFINED,
            "bigint": lambda: int(node["value"]),
            "vector": lambda: Vector(node["type"], [number_of(v) for v in node["values"]]),
            "typedArray": lambda: Typed(node["type"], [number_of(v) for v in node["values"]]),
            "root": lambda: self,
            "device": lambda: self.device_member(node.get("member")),
            "function": lambda: self.function(node["id"]),
            "global": lambda: GLOBALS[node["name"]],
            "schema": lambda: self.schema(node["id"]),
            "arrayOf": lambda: array_of(self.artifact["schemas"][node["id"]]),
            "buffer": lambda: self.buffer(node["id"]),
            "layout": lambda: self.layout(node["id"]),
            "bindGroup": lambda: self.bind_group(node["id"]),
            "computePipeline": lambda: self.pipeline(node["id"]),
        }
        if kind not in simple:
            raise Unsupported(f"values of kind '{kind}'")
        result = simple[kind]()
        made(result)
        return result

    def accessor(self, node):
        result = Accessor()
        for name in ("get", "set"):
            if name in node:
                setattr(result, name, self.function(node[name]))
        return result

    def device_member(self, name):
        if name is None:
            return self.device
        if name != "queue":
            raise Unsupported(f"Device.{name}")
        return self.device.queue

    @staticmethod
    def literal(value):
        if isinstance(value, str):
            return units(value)
        return value if value is None or isinstance(value, bool) else float(value)

    def cell(self, index):
        if index not in self.cells:
            self.cells[index] = Cell(None)
            self.cells[index].value = self.value(self.artifact["cells"][index]["value"])
        return self.cells[index]

    def function(self, index):
        if index not in self.functions:
            art = self.artifact["functions"][index]
            captures = {}
            scope = Scope(None, None)
            scope.frame = Frame(UNDEFINED, [], captures, scope)
            # There before its captures, as functions may capture themselves
            self.functions[index] = make_function(art["ir"], scope)
            for name, node in art["captures"].items():
                captures[name] = (
                    self.cell(node["id"]) if node["kind"] == "cell" else self.value(node)
                )
        return self.functions[index]


def check(artifact):
    """Finds what the host can't do before anything runs, as far as that can be told"""
    problems = set()

    def walk(node, where):
        if isinstance(node, dict):
            for item in node.values():
                walk(item, where)
        elif isinstance(node, list):
            if node and isinstance(node[0], int) and not isinstance(node[0], bool) and node[0] not in KNOWN:
                problems.add(f"{where}: IR nodes of type {node[0]}")
            for item in node:
                walk(item, where)

    for function in artifact.get("functions", []):
        walk(function["ir"], function["location"])
        for name, node in function["captures"].items():
            if node["kind"] == "import":
                problems.add(f"{function['location']}: '{name}' is an import from {node['source']}")
            if node["kind"] == "global" and node["name"] not in GLOBALS:
                problems.add(f"{function['location']}: there is no '{name}' here")
    if problems:
        raise Unsupported("\n".join(sorted(problems)))


def tagged(value):
    """A result as JSON, with what JSON doesn't have written as an object"""
    if value is UNDEFINED or value is HOLE:
        return {"$": "undefined" if value is UNDEFINED else "hole"}
    if is_number(value):
        if math.isnan(value) or math.isinf(value) or (value == 0 and math.copysign(1, value) < 0):
            return {"$": "-0" if value == 0 else number_to_string(value)}
        return value
    if is_big(value):
        return {"$": f"{value}n"}
    if isinstance(value, Arr):
        return [tagged(item) for item in value.items]
    if isinstance(value, Obj):
        return {key: tagged(value.props[key]) for key in value.keys()}
    if isinstance(value, (str, bool)) or value is None:
        return value
    raise Unsupported(f"{type(value).__name__} as a result")


def main():
    with open(sys.argv[1], encoding="utf-8") as file:
        artifact = json.load(file)
    check(artifact)
    root = Root(artifact, Device())
    surface = root.value(artifact["surface"])
    for index in artifact.get("inits", []):
        run_sync(call(root.function(index), UNDEFINED, []))
    result = promise_of(
        run_sync(call(surface.props[sys.argv[2] if len(sys.argv) > 2 else "main"], surface, []))
    )
    while jobs:
        jobs.popleft()()
    if result.state != "fulfilled":
        value = result.value
        raise SystemExit(
            f"{result.state}: {to_string(value) if result.state == 'rejected' else ''}"
        )
    print(json.dumps({"result": tagged(result.value), "log": log}))


if __name__ == "__main__":
    try:
        main()
    except Unsupported as problem:
        raise SystemExit(f"This host doesn't support:\n{problem}")
