#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从 .class 文件里移除 MethodParameters 属性。

为什么需要这一步：JDK 21 的 javac 会给「内部类的合成构造器」写出一个
MethodParameters 属性，里面外层实例那个参数的名字是空（name_index=0）。
build-tools 34 自带的 d8(R8 8.2.2) 解析这种属性时会 NPE
（Cannot invoke "String.length()" because "<parameter1>" is null），
直接导致任何带匿名内部类的代码都无法 dex 化。

MethodParameters 只用于反射拿参数名，Android 上用不到，删掉完全安全。
"""
from __future__ import annotations

import struct
import sys
from pathlib import Path

DROPPED = "MethodParameters"


def _parse_constant_pool(buf: bytes) -> tuple[int, dict]:
    """返回 (常量池结束偏移, {index: utf8 字符串})。"""
    count = struct.unpack_from(">H", buf, 8)[0]
    pool: dict[int, str] = {}
    offset = 10
    index = 1
    while index < count:
        tag = buf[offset]
        if tag == 1:  # CONSTANT_Utf8
            length = struct.unpack_from(">H", buf, offset + 1)[0]
            pool[index] = buf[offset + 3:offset + 3 + length].decode("utf-8", "replace")
            offset += 3 + length
        elif tag in (7, 8, 16, 19, 20):  # Class/String/MethodType/Module/Package
            offset += 3
        elif tag == 15:  # MethodHandle
            offset += 4
        elif tag in (3, 4, 9, 10, 11, 12, 17, 18):  # int/float/引用/NameAndType/dynamic
            offset += 5
        elif tag in (5, 6):  # long/double 占两个槽
            offset += 9
            index += 1
        else:
            raise ValueError(f"未知常量池 tag {tag} @ {offset}")
        index += 1
    return offset, pool


def _copy_attributes(buf: bytes, offset: int, pool: dict) -> tuple[bytes, int, int]:
    """复制一份属性表，丢掉 DROPPED；返回 (字节, 新偏移, 丢弃个数)。"""
    count = struct.unpack_from(">H", buf, offset)[0]
    offset += 2
    kept: list[bytes] = []
    dropped = 0
    for _ in range(count):
        name_index = struct.unpack_from(">H", buf, offset)[0]
        length = struct.unpack_from(">I", buf, offset + 2)[0]
        total = 6 + length
        chunk = buf[offset:offset + total]
        if len(chunk) != total:
            raise ValueError("属性越界，class 文件可能被截断")
        if pool.get(name_index) == DROPPED:
            dropped += 1
        else:
            kept.append(chunk)
        offset += total
    out = struct.pack(">H", len(kept)) + b"".join(kept)
    return out, offset, dropped


def strip_class_bytes(buf: bytes) -> tuple[bytes, int]:
    """返回 (处理后的字节, 丢弃的 MethodParameters 个数)。"""
    if buf[:4] != b"\xca\xfe\xba\xbe":
        raise ValueError("不是 class 文件")
    offset, pool = _parse_constant_pool(buf)
    head = buf[:offset]

    # access_flags(2) this_class(2) super_class(2)
    offset += 6
    interfaces = struct.unpack_from(">H", buf, offset)[0]
    offset += 2 + 2 * interfaces
    head += buf[len(head):offset]

    dropped_total = 0
    for _section in ("fields", "methods"):
        count = struct.unpack_from(">H", buf, offset)[0]
        offset += 2
        head += struct.pack(">H", count)
        for _ in range(count):
            start = offset
            offset += 6                      # access_flags, name_index, descriptor_index
            attrs, offset, dropped = _copy_attributes(buf, offset, pool)
            dropped_total += dropped
            head += buf[start:start + 6] + attrs

    attrs, offset, dropped = _copy_attributes(buf, offset, pool)
    dropped_total += dropped
    head += attrs
    if offset != len(buf):
        raise ValueError(f"解析结束位置 {offset} != 文件长度 {len(buf)}")
    return head, dropped_total


def strip_file(path: Path) -> int:
    """就地重写单个 class 文件，返回丢弃个数。"""
    data = path.read_bytes()
    out, dropped = strip_class_bytes(data)
    if dropped:
        path.write_bytes(out)
    return dropped


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print("用法: strip_method_parameters.py <classes 目录或 class 文件>…", file=sys.stderr)
        return 2
    total_dropped = 0
    files = 0
    for arg in argv[1:]:
        target = Path(arg)
        paths = sorted(target.rglob("*.class")) if target.is_dir() else [target]
        for path in paths:
            total_dropped += strip_file(path)
            files += 1
    print(f"[strip] {files} 个 class，移除 {total_dropped} 个 {DROPPED} 属性")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
