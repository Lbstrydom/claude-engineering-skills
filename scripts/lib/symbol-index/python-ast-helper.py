"""Python parser stage for the architectural-memory symbol index.

Driven by its sibling module python-extract.mjs (same directory). Protocol,
one JSON object per line on stdin and stdout:

  -> {"v":1,"hello":true}
  <- {"v":1,"hello":true,"python":"3.x.y"}
  -> {"v":1,"id":N,"rel":"pkg/mod.py","b64":"<source bytes>","wantSymbols":true}
  <- {"v":1,"id":N,"ok":true,"symbols":[...],"imports":[...]}
   | {"v":1,"id":N,"ok":false,"error":{"kind":"syntax|decode|internal","message":"..."}}

This script opens NO files and walks no directories: Node admits each file
through the sensitive-path egress gate, reads the bytes itself, and sends them
here. Run as `python -I -B` (isolated: no PYTHON* env, no user site, no cwd on
sys.path; no bytecode written). Standard library only; Python >= 3.9.
"""

import ast
import base64
import io
import json
import sys
import textwrap
import tokenize

PROTOCOL_VERSION = 1
MAX_MESSAGE = 200


def _write(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=True, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def _decode(raw):
    """Decode source bytes the way the interpreter would (PEP 263 cookie + BOM)."""
    encoding, _ = tokenize.detect_encoding(io.BytesIO(raw).readline)
    text = raw.decode(encoding)  # strict: a bad byte raises
    if text.startswith("\ufeff"):
        text = text[1:]
    return text


def _docstring_nodes(tree):
    """ids of the string constants that are a module, class or function docstring."""
    owners = (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)
    return {
        id(node.body[0].value)
        for node in ast.walk(tree)
        if isinstance(node, owners) and node.body
        and isinstance(node.body[0], ast.Expr)
        and isinstance(node.body[0].value, ast.Constant)
        and isinstance(node.body[0].value.value, str)
    }


def _reads_doc(tree, docstrings):
    """True when anything outside a docstring names ``__doc__`` (``exec(__doc__)``)."""
    return any(
        (isinstance(n, ast.Name) and n.id == "__doc__")
        or (isinstance(n, ast.Attribute) and n.attr == "__doc__")
        or (isinstance(n, ast.Constant) and isinstance(n.value, str) and "__doc__" in n.value and id(n) not in docstrings)
        for n in ast.walk(tree)
    )


def _mentions_of(tree, word):
    """How many times ``word`` appears as an identifier or string in the WHOLE
    tree: names in any context, attribute names, import names and aliases,
    def/class/handler/match names, global/nonlocal lists, keyword names and
    string constants. Deliberately generic: every way to rebind, alias, mutate
    or reflect on ``__all__`` (``exports = __all__``, ``from x import __all__``,
    ``global __all__`` in a function, ``globals()['__all__']``,
    ``sys.modules[__name__].__all__``) surfaces as one more mention."""
    count = 0
    docstrings = _docstring_nodes(tree)
    if _reads_doc(tree, docstrings):
        docstrings = set()  # a docstring can then be executed, so it counts like any string
    for node in ast.walk(tree):
        if id(node) in docstrings:
            continue  # prose: it can neither rebind nor reach the name
        if isinstance(node, ast.Constant) and isinstance(node.value, str) and node.value != word and word in node.value:
            # A string that merely CONTAINS it (exec("__all__.append('x')"), a
            # docstring) is opaque: count it, so the literal is not trusted.
            count += 1
            continue
        for _, value in ast.iter_fields(node):
            if isinstance(value, str):
                count += value == word
            elif isinstance(value, list):
                count += sum(1 for v in value if isinstance(v, str) and v == word)
    return count


def _literal_all(tree):
    """The module's __all__ when it is ONE literal list/tuple of strings, else None.

    Trusted only when ``__all__`` is mentioned exactly ONCE anywhere in the
    file, and that one mention is an unconditional top-level
    ``__all__ = [<str literals>]``. Any other mention could rebind, alias,
    mutate or reflect on it, so the final value is undecidable statically and
    the caller falls back to the underscore convention. (One generic rule,
    replacing a list of special cases that kept missing the next one.)
    """
    if _mentions_of(tree, "__all__") != 1:
        return None
    for stmt in tree.body:  # unconditional: a DIRECT child of the module
        if isinstance(stmt, (ast.Assign, ast.AnnAssign)):
            targets = stmt.targets if isinstance(stmt, ast.Assign) else [stmt.target]
            if (len(targets) == 1 and isinstance(targets[0], ast.Name) and targets[0].id == "__all__"
                    and isinstance(stmt.value, (ast.List, ast.Tuple))
                    and all(isinstance(e, ast.Constant) and isinstance(e.value, str) for e in stmt.value.elts)):
                return {e.value for e in stmt.value.elts}
    return None


def _is_public(name):
    if name.startswith("__") and name.endswith("__"):
        return True
    return not name.startswith("_")


def _def_signature(node):
    prefix = "async def" if isinstance(node, ast.AsyncFunctionDef) else "def"
    sig = "%s %s(%s)" % (prefix, node.name, ast.unparse(node.args))
    if node.returns is not None:
        sig += " -> " + ast.unparse(node.returns)
    return sig


def _class_signature(node):
    parts = [ast.unparse(b) for b in node.bases]
    parts += [ast.unparse(k) for k in node.keywords]
    return "class %s(%s)" % (node.name, ", ".join(parts)) if parts else "class %s" % node.name


def _span(node):
    """(start, end) lines of a definition, decorators included."""
    start = min([node.lineno] + [d.lineno for d in getattr(node, "decorator_list", [])])
    return start, getattr(node, "end_lineno", None) or node.lineno


def _symbol(node, lines, name, kind, signature, exported):
    start, end = _span(node)
    return {
        "symbolName": name,
        "kind": kind,
        "startLine": start,
        "endLine": end,
        "signature": signature,
        # Whole source lines, decorators included. The docstring travels INSIDE
        # bodyText only; there is deliberately no separate docstring field that
        # could bypass the body secret scrub.
        "bodyText": textwrap.dedent("".join(lines[start - 1:end])).rstrip("\r\n"),
        "isExported": bool(exported),
    }


# Statements whose bodies are still the enclosing scope (a def under
# `if TYPE_CHECKING:` or `try: ... except ImportError:` is module-level).
_BLOCKS = tuple(getattr(ast, n) for n in ("If", "Try", "TryStar", "With", "AsyncWith", "For", "AsyncFor", "While", "Match") if hasattr(ast, n))


def _scope_defs(body):
    """Definitions in a scope, descending into control-flow blocks but never into defs."""
    for node in body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            yield node
        elif isinstance(node, _BLOCKS):
            children = list(getattr(node, "body", [])) + list(getattr(node, "orelse", [])) + list(getattr(node, "finalbody", []))
            for h in getattr(node, "handlers", []):
                children += h.body
            for case in getattr(node, "cases", []):  # match/case
                children += case.body
            yield from _scope_defs(children)


def extract_symbols(tree, text):
    declared = _literal_all(tree)
    # Once per file, not once per symbol, and on Python's OWN line boundaries
    # (LF, CRLF, CR). str.splitlines also splits on VT, FF, FS/GS/RS, NEL and the
    # Unicode line/paragraph separators, which can sit inside a string literal
    # and would shift every later slice off the AST line numbers.
    lines = io.StringIO(text, newline="").readlines()

    def exported(name):
        return name in declared if declared is not None else _is_public(name)

    out = []
    for node in _scope_defs(tree.body):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            out.append(_symbol(node, lines, node.name, "function", _def_signature(node), exported(node.name)))
            continue
        cls_exported = exported(node.name)
        out.append(_symbol(node, lines, node.name, "class", _class_signature(node), cls_exported))
        for item in _scope_defs(node.body):
            if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                out.append(_symbol(
                    item, lines, "%s.%s" % (node.name, item.name), "method",
                    _def_signature(item), cls_exported and _is_public(item.name),
                ))
    return out


def extract_imports(tree):
    """Import refs in the shape arch-intent's resolvePythonImport consumes."""
    refs = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                refs.append({
                    "kind": "import", "module": alias.name, "names": [],
                    "isRelative": False, "dotCount": 0, "line": node.lineno,
                })
        elif isinstance(node, ast.ImportFrom):
            level = node.level or 0
            refs.append({
                "kind": "from", "module": node.module or "",
                "names": [a.name for a in node.names],
                "isRelative": level > 0, "dotCount": level, "line": node.lineno,
            })
    refs.sort(key=lambda r: (r["line"], r["module"]))
    return refs


def handle(req):
    rid = req.get("id")
    rel = str(req.get("rel") or "<source>")
    try:
        raw = base64.b64decode(req.get("b64") or "", validate=True)
    except (ValueError, TypeError) as err:
        return {"v": PROTOCOL_VERSION, "id": rid, "ok": False,
                "error": {"kind": "internal", "message": ("bad b64: %s" % err)[:MAX_MESSAGE]}}
    try:
        text = _decode(raw)
    except (SyntaxError, UnicodeDecodeError, LookupError) as err:
        return {"v": PROTOCOL_VERSION, "id": rid, "ok": False,
                "error": {"kind": "decode", "message": str(err)[:MAX_MESSAGE]}}
    try:
        tree = ast.parse(text, filename=rel)
    except (SyntaxError, ValueError, RecursionError) as err:
        return {"v": PROTOCOL_VERSION, "id": rid, "ok": False,
                "error": {"kind": "syntax", "message": str(err)[:MAX_MESSAGE]}}
    symbols = extract_symbols(tree, text) if req.get("wantSymbols") else []
    return {"v": PROTOCOL_VERSION, "id": rid, "ok": True, "symbols": symbols, "imports": extract_imports(tree)}


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            _write({"v": PROTOCOL_VERSION, "id": None, "ok": False,
                    "error": {"kind": "internal", "message": "request is not JSON"}})
            continue
        if not isinstance(req, dict) or req.get("v") != PROTOCOL_VERSION:
            _write({"v": PROTOCOL_VERSION, "id": None, "ok": False,
                    "error": {"kind": "internal", "message": "unsupported protocol version"}})
            continue
        if req.get("hello"):
            _write({"v": PROTOCOL_VERSION, "hello": True, "python": "%d.%d.%d" % sys.version_info[:3]})
            continue
        try:
            _write(handle(req))
        except Exception as err:  # one bad file never fails the batch
            _write({"v": PROTOCOL_VERSION, "id": req.get("id"), "ok": False,
                    "error": {"kind": "internal", "message": ("%s: %s" % (type(err).__name__, err))[:MAX_MESSAGE]}})


if __name__ == "__main__":
    main()
