# 两端共用的契约样本

- valid/empty.json 覆盖全部必需集合的空边界。
- valid/migration.json 摘录 0.1 的三张表，包含独立的 JetPack、PyTorch 和 Debian 声明。用 data/baseline/registry-0.1/registry.json 核对原文。
- valid/catalog.json 使用 catalog-source.json 中的虚构数据验证两类制品和 Provider 的验证链。不可用作产品目录。
- invalid/unknown-version.json 必须在结构层拒绝。
- cases.json 每项从 valid 下的 base 样本开始，只改一处。path 为本测试使用的简单对象键和数组下标路径。有 value 则写入，否则删除字段。error 为 schema 表示两端均拒绝，其余表示结构合法、Python 语义层须报告指定代码。该约定使反例不必复制整份快照。
