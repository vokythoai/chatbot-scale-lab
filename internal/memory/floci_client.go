package memory

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	ddbtypes "github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	s3types "github.com/aws/aws-sdk-go-v2/service/s3/types"
)

const (
	PersonaTableName  = "chatbot_personas"
	ArchiveBucketName = "chatbot-cold-archive"
)

// FlociClient talks standard AWS SDK v2 (DynamoDB for Personas + S3 for Cold Archive).
// Point AWS_ENDPOINT_URL at Floci (http://floci:4566) for local dev, or leave empty for real AWS.
type FlociClient struct {
	ddb    *dynamodb.Client
	s3c    *s3.Client
	bucket string
	table  string
}

func NewFlociClient(ctx context.Context, endpointURL, region string) (*FlociClient, error) {
	if region == "" {
		region = "us-east-1"
	}
	opts := []func(*config.LoadOptions) error{
		config.WithRegion(region),
	}
	if endpointURL != "" {
		opts = append(opts, config.WithCredentialsProvider(
			credentials.NewStaticCredentialsProvider("test", "test", ""),
		))
	}
	cfg, err := config.LoadDefaultConfig(ctx, opts...)
	if err != nil {
		return nil, err
	}

	ddbClient := dynamodb.NewFromConfig(cfg, func(o *dynamodb.Options) {
		if endpointURL != "" {
			o.BaseEndpoint = aws.String(endpointURL)
		}
	})
	s3Client := s3.NewFromConfig(cfg, func(o *s3.Options) {
		if endpointURL != "" {
			o.BaseEndpoint = aws.String(endpointURL)
			o.UsePathStyle = true
		}
	})

	fc := &FlociClient{
		ddb:    ddbClient,
		s3c:    s3Client,
		bucket: ArchiveBucketName,
		table:  PersonaTableName,
	}
	if err := fc.ensureResources(ctx); err != nil {
		return nil, err
	}
	return fc, nil
}

func (f *FlociClient) ensureResources(ctx context.Context) error {
	cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	// Check DescribeTable first so real AWS least-privilege IAM roles (without CreateTable) work
	// when the table is already provisioned by Terraform/CloudFormation.
	if _, err := f.ddb.DescribeTable(cctx, &dynamodb.DescribeTableInput{
		TableName: aws.String(f.table),
	}); err != nil {
		_, err = f.ddb.CreateTable(cctx, &dynamodb.CreateTableInput{
			TableName: aws.String(f.table),
			AttributeDefinitions: []ddbtypes.AttributeDefinition{
				{AttributeName: aws.String("user_id"), AttributeType: ddbtypes.ScalarAttributeTypeS},
			},
			KeySchema: []ddbtypes.KeySchemaElement{
				{AttributeName: aws.String("user_id"), KeyType: ddbtypes.KeyTypeHash},
			},
			BillingMode: ddbtypes.BillingModePayPerRequest,
		})
		if err != nil {
			var inUse *ddbtypes.ResourceInUseException
			if !errors.As(err, &inUse) && !strings.Contains(err.Error(), "ResourceInUse") {
				return fmt.Errorf("create dynamodb table %s: %w", f.table, err)
			}
		}
	}

	// Check HeadBucket first so least-privilege IAM roles (without CreateBucket) work on pre-created buckets.
	if _, err := f.s3c.HeadBucket(cctx, &s3.HeadBucketInput{
		Bucket: aws.String(f.bucket),
	}); err != nil {
		_, err = f.s3c.CreateBucket(cctx, &s3.CreateBucketInput{
			Bucket: aws.String(f.bucket),
		})
		if err != nil {
			var owned *s3types.BucketAlreadyOwnedByYou
			var exists *s3types.BucketAlreadyExists
			if !errors.As(err, &owned) && !errors.As(err, &exists) && !strings.Contains(err.Error(), "BucketAlready") {
				return fmt.Errorf("create s3 bucket %s: %w", f.bucket, err)
			}
		}
	}
	return nil
}

func (f *FlociClient) GetPersona(ctx context.Context, userID string) (UserPersona, bool, error) {
	out, err := f.ddb.GetItem(ctx, &dynamodb.GetItemInput{
		TableName: aws.String(f.table),
		Key: map[string]ddbtypes.AttributeValue{
			"user_id": &ddbtypes.AttributeValueMemberS{Value: userID},
		},
	})
	if err != nil {
		return UserPersona{}, false, err
	}
	if len(out.Item) == 0 {
		return UserPersona{}, false, nil
	}
	return parsePersonaItem(userID, out.Item), true, nil
}

// UpsertPersona atomically increments the DynamoDB version via UpdateItem (ADD version :one)
// so concurrent upserts never collide or regress to an older cache scope.
func (f *FlociClient) UpsertPersona(ctx context.Context, p UserPersona) (UserPersona, error) {
	if p.UserID == "" {
		return p, errors.New("user_id is required")
	}
	p.Version = 0 // Ignore any client-supplied version

	out, err := f.ddb.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(f.table),
		Key: map[string]ddbtypes.AttributeValue{
			"user_id": &ddbtypes.AttributeValueMemberS{Value: p.UserID},
		},
		UpdateExpression: aws.String("SET #nm = :n, #rl = :r, tone = :t, #lg = :l, system_prompt = :sp ADD version :one"),
		ExpressionAttributeNames: map[string]string{
			"#nm": "name",
			"#rl": "role",
			"#lg": "language",
		},
		ExpressionAttributeValues: map[string]ddbtypes.AttributeValue{
			":n":   &ddbtypes.AttributeValueMemberS{Value: p.Name},
			":r":   &ddbtypes.AttributeValueMemberS{Value: p.Role},
			":t":   &ddbtypes.AttributeValueMemberS{Value: p.Tone},
			":l":   &ddbtypes.AttributeValueMemberS{Value: p.Language},
			":sp":  &ddbtypes.AttributeValueMemberS{Value: p.SystemPrompt},
			":one": &ddbtypes.AttributeValueMemberN{Value: "1"},
		},
		ReturnValues: ddbtypes.ReturnValueAllNew,
	})
	if err != nil {
		return UserPersona{}, err
	}
	return parsePersonaItem(p.UserID, out.Attributes), nil
}

func parsePersonaItem(userID string, item map[string]ddbtypes.AttributeValue) UserPersona {
	p := DefaultPersona(userID)
	if v, ok := item["name"].(*ddbtypes.AttributeValueMemberS); ok {
		p.Name = v.Value
	}
	if v, ok := item["role"].(*ddbtypes.AttributeValueMemberS); ok {
		p.Role = v.Value
	}
	if v, ok := item["tone"].(*ddbtypes.AttributeValueMemberS); ok {
		p.Tone = v.Value
	}
	if v, ok := item["language"].(*ddbtypes.AttributeValueMemberS); ok {
		p.Language = v.Value
	}
	if v, ok := item["system_prompt"].(*ddbtypes.AttributeValueMemberS); ok {
		p.SystemPrompt = v.Value
	}
	if v, ok := item["version"].(*ddbtypes.AttributeValueMemberN); ok {
		if n, err := strconv.Atoi(v.Value); err == nil && n > 0 {
			p.Version = n
		}
	}
	return p
}

func (f *FlociClient) ArchiveTurn(ctx context.Context, turn TurnArchive) (string, error) {
	payload, err := json.Marshal(turn)
	if err != nil {
		return "", err
	}
	payload = append(payload, '\n')

	day := turn.Timestamp.UTC().Format("2006-01-02")
	key := fmt.Sprintf("users/%s/%s/%d-%s.jsonl",
		sanitizeKeySegment(turn.UserID), day, turn.Timestamp.UnixNano(), sanitizeKeySegment(turn.SessionID))

	_, err = f.s3c.PutObject(ctx, &s3.PutObjectInput{
		Bucket:      aws.String(f.bucket),
		Key:         aws.String(key),
		Body:        bytes.NewReader(payload),
		ContentType: aws.String("application/x-ndjson"),
	})
	return key, err
}

func sanitizeKeySegment(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return "anon"
	}
	replacer := strings.NewReplacer("/", "_", "\\", "_", "..", "_", " ", "_")
	return replacer.Replace(s)
}
