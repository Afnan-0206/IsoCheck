#include "isocheck/history.h"

#include <sstream>
#include <limits>
#include <algorithm>
#include <stdexcept>
#include <unordered_map>

namespace isocheck {

// --- MicroOp JSON ---

static int64_t exact_int64(const nlohmann::json& value) {
    if (!value.is_number_integer() ||
        (value.is_number_unsigned() && value.get<uint64_t>() > static_cast<uint64_t>(std::numeric_limits<int64_t>::max()))) {
        throw std::runtime_error("Expected signed 64-bit integer");
    }
    return value.get<int64_t>();
}

void to_json(nlohmann::json& j, const MicroOp& op) {
    if (op.type == MicroOpType::kAppend) {
        j = nlohmann::json::array({"append", op.key, op.append_val});
    } else {
        if (op.read_result.has_value()) {
            j = nlohmann::json::array({"r", op.key, op.read_result.value()});
        } else {
            j = nlohmann::json::array({"r", op.key, nullptr});
        }
    }
}

void from_json(const nlohmann::json& j, MicroOp& op) {
    if (!j.is_array() || j.size() != 3) {
        throw std::runtime_error("MicroOp must be an array of exactly 3 elements");
    }

    const auto& op_type = j[0].get<std::string>();
    op.key = exact_int64(j[1]);

    if (op_type == "append") {
        if (j.size() != 3) {
            throw std::runtime_error("append micro-op must have 3 elements");
        }
        op.type = MicroOpType::kAppend;
        op.append_val = exact_int64(j[2]);
        op.read_result = std::nullopt;
    } else if (op_type == "r") {
        op.type = MicroOpType::kRead;
        op.append_val = 0;
        if (j[2].is_null()) {
            op.read_result = std::nullopt;
        } else {
            if (!j[2].is_array()) throw std::runtime_error("Read result must be null or array");
            std::vector<int64_t> values;
            for (const auto& value : j[2]) values.push_back(exact_int64(value));
            op.read_result = std::move(values);
        }
    } else {
        throw std::runtime_error("Unknown micro-op type: " + op_type);
    }
}

// --- Op JSON ---

static OpType parse_op_type(const std::string& s) {
    if (s == "invoke") return OpType::kInvoke;
    if (s == "ok")     return OpType::kOk;
    if (s == "fail")   return OpType::kFail;
    if (s == "info")   return OpType::kInfo;
    throw std::runtime_error("Unknown op type: " + s);
}

static std::string op_type_to_string(OpType t) {
    switch (t) {
        case OpType::kInvoke: return "invoke";
        case OpType::kOk:     return "ok";
        case OpType::kFail:   return "fail";
        case OpType::kInfo:   return "info";
    }
    // Unreachable, but silences compiler warning.
    return "unknown";
}

void to_json(nlohmann::json& j, const Op& op) {
    j = nlohmann::json{
        {"index", op.index},
        {"type", op_type_to_string(op.type)},
        {"process", op.process},
        {"f", op.f},
        {"value", op.value},
        {"time", op.time},
    };
}

void from_json(const nlohmann::json& j, Op& op) {
    op.index = exact_int64(j.at("index"));
    op.type = parse_op_type(j.at("type").get<std::string>());
    op.process = exact_int64(j.at("process"));
    op.f = j.at("f").get<std::string>();
    op.value = j.at("value").get<std::vector<MicroOp>>();
    op.time = exact_int64(j.at("time"));
}

// --- Parsing ---

History parse_history(const std::string& jsonl) {
    std::istringstream stream(jsonl);
    return parse_history_stream(stream);
}

History parse_history_stream(std::istream& in) {
    History history;
    std::string line;
    int line_num = 0;

    while (std::getline(in, line)) {
        ++line_num;
        // Skip empty lines and comments
        auto first = line.find_first_not_of(" \t\r\n");
        if (first == std::string::npos || line[first] == '#') continue;

        try {
            auto j = nlohmann::json::parse(line);
            history.ops.push_back(j.get<Op>());
        } catch (const std::exception& e) {
            throw std::runtime_error(
                "Failed to parse history line " + std::to_string(line_num) +
                ": " + e.what());
        }
    }

    return history;
}

HistoryValidation validate_history(const History& history) {
    std::optional<int64_t> previous_index;
    std::unordered_map<int64_t, int64_t> last_times;
    std::unordered_map<int64_t, const Op*> pending;
    for (const auto& op : history.ops) {
        auto invalid = [&](const std::string& message) {
            return HistoryValidation{"Event " + std::to_string(op.index) + ": " + message, false};
        };
        if (previous_index && op.index <= *previous_index) return invalid("indices must be unique and strictly increasing");
        previous_index = op.index;
        if (op.f != "txn") return invalid("unsupported operation family");
        auto previous_time = last_times.find(op.process);
        if (previous_time != last_times.end() && op.time < previous_time->second) return invalid("process time goes backwards");
        last_times[op.process] = op.time;
        if (op.type == OpType::kInvoke) {
            if (op.value.empty()) return invalid("empty invocation");
            if (pending.count(op.process)) return invalid("duplicate pending invocation");
            pending[op.process] = &op;
        } else {
            auto it = pending.find(op.process);
            if (it == pending.end()) return invalid("completion without matching invocation");
            const auto& plan = it->second->value;
            if (op.value.size() > plan.size() ||
                (op.type == OpType::kOk && op.value.size() != plan.size())) return invalid("completion operation count does not match plan");
            for (size_t i = 0; i < op.value.size(); ++i) {
                const auto& a = plan[i];
                const auto& b = op.value[i];
                if (a.type != b.type || a.key != b.key ||
                    (a.type == MicroOpType::kAppend && a.append_val != b.append_val)) return invalid("completion does not match invocation prefix");
            }
            pending.erase(it);
        }
    }
    return {"", !pending.empty()};
}

std::vector<Transaction> extract_transactions(const History& history) {
    auto validation = validate_history(history);
    if (!validation.error.empty() || validation.interrupted) {
        throw std::runtime_error(validation.error.empty() ? "Incomplete history" : validation.error);
    }
    // Map from process id to the pending invoke op for that process.
    // Invariant: at most one pending invoke per process at a time.
    std::unordered_map<int64_t, const Op*> pending;
    std::vector<Transaction> txns;

    for (const auto& op : history.ops) {
        if (op.type == OpType::kInvoke) {
            // Structural validation has already checked the pairing.
            pending[op.process] = &op;
        } else {
            // This is a completion (ok/fail/info). Find the matching invoke.
            auto it = pending.find(op.process);
            if (it == pending.end()) {
                throw std::logic_error("Validated completion lost its invocation");
            }

            const Op* invoke = it->second;
            pending.erase(it);

            // Skip definitely-aborted transactions: they don't install
            // versions and can't create dependency edges.
            // We handle G1a (aborted reads) separately by checking if
            // any ok transaction read values from fail transactions.
            if (op.type == OpType::kFail) continue;

            Transaction txn;
            txn.index = op.index;
            txn.process = op.process;
            txn.completion = op.type;
            txn.value = op.value;  // Use the completion's values (has read results)
            txn.invoke_time = invoke->time;
            txn.complete_time = op.time;
            txns.push_back(std::move(txn));
        }
    }

    return txns;
}

}  // namespace isocheck
